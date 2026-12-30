import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpHandler;
import com.sun.net.httpserver.HttpServer;
import java.io.*;
import java.net.HttpURLConnection;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.zip.GZIPOutputStream;

/*
 * Server.java — Zero-Dependency Java 21 HTTP Bridge for India Multi-City AQI Auditor
 *
 * Role in the 4-Tier Architecture:
 *   1. Serves static frontend assets strictly from ./public/ (with GZIP, ETag/304, & Expires caching).
 *   2. Exposes /health for Docker/cloud uptime checks (also supports `java Server --health`).
 *   3. Manages HttpOnly session tokens in memory using SecureRandom after C verifies login.
 *   4. Bridges /api/* requests to the compiled C binary (`aqi_system --json <cmd> ...`) via ProcessBuilder.
 */
public class Server {

    /* Root folder for web assets; StaticHandler rejects paths resolving outside this directory */
    private static final Path PUBLIC_ROOT = Paths.get("public").toAbsolutePath().normalize();

    /* Static caching (24h Expires/max-age for CSS/JS/icons) and minimum size for GZIP compression */
    private static final long STATIC_MAX_AGE_SEC = 86400L;
    private static final int GZIP_MIN_BYTES = 512;

    /* Maximum allowed POST request body size (64 KB) to prevent memory exhaustion */
    private static final int MAX_BODY_BYTES = 64 * 1024;

    /* Sliding TTL (30 min) and hard cap on concurrent official login sessions */
    private static final long SESSION_TTL_MS = 30L * 60L * 1000L;
    private static final int MAX_ACTIVE_SESSIONS = 256;

    /* Per-IP failed-login throttling window (10 bad tries within 60 seconds) */
    private static final int MAX_LOGIN_FAILURES = 10;
    private static final long LOGIN_WINDOW_MS = 60L * 1000L;

    private static final class SessionEntry {
        final String password;
        volatile long expiresAt;
        SessionEntry(String password, long expiresAt) {
            this.password = password;
            this.expiresAt = expiresAt;
        }
    }

    private static final class FailureWindow {
        int count;
        long windowStart;
        FailureWindow(int count, long windowStart) {
            this.count = count;
            this.windowStart = windowStart;
        }
    }

    private static final class PayloadTooLargeException extends IOException {
        private static final long serialVersionUID = 1L;
        PayloadTooLargeException() { super("Request body exceeds 64 KB limit."); }
    }

    /* Thread-safe map of active session tokens -> verified password + expiry */
    private static final Map<String, SessionEntry> ACTIVE_SESSIONS = new ConcurrentHashMap<>();
    private static final Map<String, FailureWindow> LOGIN_FAILURES = new ConcurrentHashMap<>();

    /* Cryptographically strong RNG for generating unguessable session tokens */
    private static final SecureRandom SECURE_RANDOM = new SecureRandom();

    public static void main(String[] args) throws Exception {
        /* Read PORT from environment (Render/Railway/Fly inject this dynamically; defaults to 8080) */
        int port = Integer.parseInt(System.getenv().getOrDefault("PORT", "8080"));

        /* Used by Dockerfile HEALTHCHECK: probes /health and exits 0 if HTTP 200 */
        if (args.length > 0 && "--health".equals(args[0])) {
            HttpURLConnection conn = (HttpURLConnection) URI.create("http://127.0.0.1:" + port + "/health").toURL().openConnection();
            conn.setConnectTimeout(2000);
            conn.setReadTimeout(2000);
            System.exit(conn.getResponseCode() == 200 ? 0 : 1);
        }

        HttpServer server = HttpServer.create(new InetSocketAddress(port), 0);

        /* Static file & health routes */
        server.createContext("/", new StaticHandler());
        server.createContext("/health", new HealthHandler());

        /* Public read-only C backend API routes */
        server.createContext("/api/report", new ApiHandler("report"));
        server.createContext("/api/detail", new ApiHandler("detail"));
        server.createContext("/api/history", new ApiHandler("history"));
        server.createContext("/api/alerts", new ApiHandler("alerts"));

        /* Authentication & Official-only C backend API routes (POST + Session required) */
        server.createContext("/api/session", new ApiHandler("session"));
        server.createContext("/api/login", new ApiHandler("login"));
        server.createContext("/api/logout", new ApiHandler("logout"));
        server.createContext("/api/industries", new ApiHandler("industries"));
        server.createContext("/api/edit-aqi", new ApiHandler("edit-aqi"));
        server.createContext("/api/add-aqi", new ApiHandler("add-aqi"));
        server.createContext("/api/sync-batch", new ApiHandler("sync-batch"));
        server.createContext("/api/add-station", new ApiHandler("add-station"));
        server.createContext("/api/delete-station", new ApiHandler("delete-station"));
        server.createContext("/api/add-industry", new ApiHandler("add-industry"));
        server.createContext("/api/edit-industry", new ApiHandler("edit-industry"));
        server.createContext("/api/delete-industry", new ApiHandler("delete-industry"));
        server.createContext("/api/audit", new ApiHandler("audit"));

        /* Thread pool allows multiple concurrent browser requests instead of single-threaded blocking */
        server.setExecutor(Executors.newFixedThreadPool(8));
        server.start();
        System.out.println("===================================================");
        System.out.println("  Server running at http://localhost:" + port);
        System.out.println("  Backend: " + getExecutablePath());
        System.out.println("  Press Ctrl + C to stop.");
        System.out.println("===================================================");
    }

    /* Picks Windows (aqi_system.exe) or Linux/macOS (aqi_system) compiled C binary */
    private static String getExecutablePath() {
        File winExe = new File("aqi_system.exe");
        if (winExe.exists()) return winExe.getAbsolutePath();
        File unixExe = new File("aqi_system");
        return unixExe.getAbsolutePath();
    }

    /*
     * Synchronized so two HTTP threads never write to the same .DAT file at the exact same instant.
     * Launches `aqi_system --json <args...>` as an OS subprocess and captures its JSON stdout.
     */
    private static synchronized String runCJson(String... args) throws Exception {
        File exe = new File(getExecutablePath());
        if (!exe.exists()) {
            return "{\"ok\":false,\"error\":\"Compiled C executable not found. Run 'gcc test.c -o aqi_system' first.\"}";
        }

        List<String> cmd = new ArrayList<>();
        cmd.add(exe.getAbsolutePath());
        cmd.add("--json");
        Collections.addAll(cmd, args);

        ProcessBuilder pb = new ProcessBuilder(cmd);
        pb.redirectErrorStream(true);
        Process proc = pb.start();
        proc.getOutputStream().close();

        final StringBuilder out = new StringBuilder();
        Thread reader = new Thread(new Runnable() {
            public void run() {
                try (BufferedReader br = new BufferedReader(
                        new InputStreamReader(proc.getInputStream(), StandardCharsets.UTF_8))) {
                    String line;
                    while ((line = br.readLine()) != null) {
                        out.append(line).append("\n");
                    }
                } catch (IOException ignored) {}
            }
        });
        reader.setDaemon(true);
        reader.start();

        boolean finished = proc.waitFor(5, TimeUnit.SECONDS);
        if (!finished) {
            proc.destroyForcibly();
            return "{\"ok\":false,\"error\":\"Backend process timed out.\"}";
        }
        reader.join(500);
        return out.toString().trim();
    }

    private static String cleanLine(String s) {
        if (s == null) return "";
        return s.replace("\r", " ").replace("\n", " ").trim();
    }

    private static String cleanToken(String s, String fallback) {
        String c = cleanLine(s).replace(" ", "-");
        return c.isEmpty() ? fallback : c;
    }

    private static String cleanNum(String s, String fallback) {
        String c = cleanLine(s);
        if (c.isEmpty()) return fallback;
        try {
            Double.parseDouble(c);
            return c;
        } catch (NumberFormatException e) {
            return fallback;
        }
    }

    /* Strictly parses an integer parameter (rejects decimals like "1.5" or text) */
    private static int cleanInt(String s, int fallback) {
        String c = cleanLine(s);
        if (c.isEmpty()) return fallback;
        try {
            return Integer.parseInt(c);
        } catch (NumberFormatException e) {
            return fallback;
        }
    }

    /* Adds defensive security headers, CSP, and cache controls */
    private static void addSecurityHeaders(HttpExchange ex, boolean isApi) {
        ex.getResponseHeaders().set("X-Content-Type-Options", "nosniff");
        ex.getResponseHeaders().set("X-Frame-Options", "SAMEORIGIN");
        ex.getResponseHeaders().set("Referrer-Policy", "no-referrer");
        if (isApi) {
            ex.getResponseHeaders().set("Cache-Control", "no-store");
            ex.getResponseHeaders().set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
        } else {
            ex.getResponseHeaders().set("Content-Security-Policy",
                "default-src 'self'; " +
                "script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net; " +
                "style-src 'self' 'unsafe-inline'; " +
                "img-src 'self' data:; " +
                "connect-src 'self' https://air-quality-api.open-meteo.com https://geocoding-api.open-meteo.com https://api.data.gov.in; " +
                "object-src 'none'; base-uri 'self'; frame-ancestors 'self'");
        }
    }

    private static String jsonEscape(String s) {
        if (s == null) return "";
        StringBuilder sb = new StringBuilder(s.length() + 16);
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == '\\') sb.append("\\\\");
            else if (c == '"') sb.append("\\\"");
            else if (c == '\n') sb.append("\\n");
            else if (c == '\r') sb.append("\\r");
            else if (c == '\t') sb.append("\\t");
            else if (c < 0x20) sb.append(' ');
            else sb.append(c);
        }
        return sb.toString();
    }

    private static String jsonError(String msg) {
        return "{\"ok\":false,\"error\":\"" + jsonEscape(msg) + "\"}";
    }

    private static Map<String, String> parseParams(String body) throws UnsupportedEncodingException {
        Map<String, String> map = new HashMap<>();
        if (body == null || body.trim().isEmpty()) return map;
        String[] pairs = body.split("&");
        for (String pair : pairs) {
            int idx = pair.indexOf('=');
            if (idx > 0) {
                String key = URLDecoder.decode(pair.substring(0, idx), "UTF-8");
                String val = URLDecoder.decode(pair.substring(idx + 1), "UTF-8");
                map.put(key, val);
            }
        }
        return map;
    }

    private static String readBoundedBody(HttpExchange ex, int maxBytes) throws IOException {
        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        try (InputStream is = ex.getRequestBody()) {
            byte[] buf = new byte[1024];
            int total = 0;
            int len;
            while ((len = is.read(buf)) != -1) {
                total += len;
                if (total > maxBytes) {
                    throw new PayloadTooLargeException();
                }
                baos.write(buf, 0, len);
            }
        }
        return new String(baos.toByteArray(), StandardCharsets.UTF_8);
    }

    private static boolean acceptsGzip(HttpExchange ex) {
        String enc = ex.getRequestHeaders().getFirst("Accept-Encoding");
        return enc != null && enc.toLowerCase(Locale.ROOT).contains("gzip");
    }

    private static byte[] gzipCompress(byte[] raw) throws IOException {
        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        try (GZIPOutputStream gz = new GZIPOutputStream(baos)) {
            gz.write(raw);
        }
        return baos.toByteArray();
    }

    private static String computeETag(byte[] raw, boolean gzipped) {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(raw);
            StringBuilder hex = new StringBuilder(16);
            for (int i = 0; i < 8; i++) {
                hex.append(String.format("%02x", digest[i]));
            }
            return "\"" + hex + (gzipped ? "-gzip\"" : "\"");
        } catch (Exception e) {
            return "\"" + raw.length + (gzipped ? "-gzip\"" : "\"");
        }
    }

    private static void sendJson(HttpExchange ex, int status, String json) throws IOException {
        byte[] rawBytes = json.getBytes(StandardCharsets.UTF_8);
        ex.getResponseHeaders().set("Content-Type", "application/json; charset=utf-8");
        ex.getResponseHeaders().set("Vary", "Accept-Encoding");
        byte[] outBytes = rawBytes;
        if (rawBytes.length >= GZIP_MIN_BYTES && acceptsGzip(ex)) {
            outBytes = gzipCompress(rawBytes);
            ex.getResponseHeaders().set("Content-Encoding", "gzip");
        }
        ex.sendResponseHeaders(status, outBytes.length);
        try (OutputStream os = ex.getResponseBody()) {
            os.write(outBytes);
        }
        ex.close();
    }

    private static String cleanPass(String s) {
        if (s == null) return "";
        return s.replace("\r", "").replace("\n", "");
    }

    private static String generateSessionToken() {
        byte[] bytes = new byte[24];
        SECURE_RANDOM.nextBytes(bytes);
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
    }

    private static String getSessionPassword(String token) {
        if (token == null || token.isEmpty()) return null;
        SessionEntry entry = ACTIVE_SESSIONS.get(token);
        if (entry == null) return null;
        long now = System.currentTimeMillis();
        if (now > entry.expiresAt) {
            ACTIVE_SESSIONS.remove(token, entry);
            return null;
        }
        entry.expiresAt = now + SESSION_TTL_MS;
        return entry.password;
    }

    private static void storeSession(String token, String pass) {
        long now = System.currentTimeMillis();
        ACTIVE_SESSIONS.entrySet().removeIf(e -> now > e.getValue().expiresAt);
        while (ACTIVE_SESSIONS.size() >= MAX_ACTIVE_SESSIONS) {
            String oldestKey = null;
            long earliest = Long.MAX_VALUE;
            for (Map.Entry<String, SessionEntry> entry : ACTIVE_SESSIONS.entrySet()) {
                if (entry.getValue().expiresAt < earliest) {
                    earliest = entry.getValue().expiresAt;
                    oldestKey = entry.getKey();
                }
            }
            if (oldestKey == null) break;
            ACTIVE_SESSIONS.remove(oldestKey);
        }
        ACTIVE_SESSIONS.put(token, new SessionEntry(pass, now + SESSION_TTL_MS));
    }

    private static String getClientIp(HttpExchange ex) {
        return (ex.getRemoteAddress() != null && ex.getRemoteAddress().getAddress() != null)
            ? ex.getRemoteAddress().getAddress().getHostAddress()
            : "unknown";
    }

    private static boolean isLoginBlocked(String ip) {
        FailureWindow w = LOGIN_FAILURES.get(ip);
        if (w == null) return false;
        long now = System.currentTimeMillis();
        synchronized (w) {
            if (now - w.windowStart > LOGIN_WINDOW_MS) {
                LOGIN_FAILURES.remove(ip, w);
                return false;
            }
            return w.count >= MAX_LOGIN_FAILURES;
        }
    }

    private static void recordLoginFailure(String ip) {
        long now = System.currentTimeMillis();
        FailureWindow w = LOGIN_FAILURES.computeIfAbsent(ip, k -> new FailureWindow(0, now));
        synchronized (w) {
            if (now - w.windowStart > LOGIN_WINDOW_MS) {
                w.windowStart = now;
                w.count = 1;
            } else {
                w.count++;
            }
        }
    }

    private static void clearLoginFailures(String ip) {
        LOGIN_FAILURES.remove(ip);
    }

    private static String extractSessionToken(HttpExchange ex, Map<String, String> params) {
        String headerToken = ex.getRequestHeaders().getFirst("X-Session-Token");
        if (headerToken != null && !headerToken.trim().isEmpty()) return headerToken.trim();
        String cookieHeader = ex.getRequestHeaders().getFirst("Cookie");
        if (cookieHeader != null) {
            for (String part : cookieHeader.split(";")) {
                String trimmed = part.trim();
                if (trimmed.startsWith("aqi_session=")) {
                    return trimmed.substring("aqi_session=".length()).trim();
                }
            }
        }
        String paramToken = params.get("token");
        return paramToken == null ? "" : paramToken.trim();
    }

    static class HealthHandler implements HttpHandler {
        public void handle(HttpExchange ex) throws IOException {
            addSecurityHeaders(ex, true);
            byte[] resp = "{\"status\":\"ok\"}".getBytes(StandardCharsets.UTF_8);
            ex.getResponseHeaders().set("Content-Type", "application/json; charset=utf-8");
            ex.sendResponseHeaders(200, resp.length);
            ex.getResponseBody().write(resp);
            ex.close();
        }
    }

    /* Serves static HTML/CSS/JS files strictly inside ./public/ with GZIP, ETag/304, and Expires headers */
    static class StaticHandler implements HttpHandler {
        public void handle(HttpExchange ex) throws IOException {
            addSecurityHeaders(ex, false);
            String reqPath = ex.getRequestURI().getPath();
            if (reqPath == null || reqPath.equals("/")) reqPath = "/index.html";

            String relative = reqPath.startsWith("/") ? reqPath.substring(1) : reqPath;
            Path filePath = PUBLIC_ROOT.resolve(relative).normalize();
            if (!filePath.startsWith(PUBLIC_ROOT) || !Files.exists(filePath) || Files.isDirectory(filePath)) {
                byte[] msg = "404 Not Found".getBytes(StandardCharsets.UTF_8);
                ex.sendResponseHeaders(404, msg.length);
                ex.getResponseBody().write(msg);
                ex.close();
                return;
            }

            boolean isHtml = reqPath.endsWith(".html");
            boolean isCompressibleText = isHtml || reqPath.endsWith(".css") || reqPath.endsWith(".js")
                || reqPath.endsWith(".json") || reqPath.endsWith(".svg");

            String mime = "text/plain; charset=utf-8";
            if (isHtml) mime = "text/html; charset=utf-8";
            else if (reqPath.endsWith(".css")) mime = "text/css; charset=utf-8";
            else if (reqPath.endsWith(".js")) mime = "application/javascript; charset=utf-8";
            else if (reqPath.endsWith(".json")) mime = "application/json; charset=utf-8";
            else if (reqPath.endsWith(".svg")) mime = "image/svg+xml";
            else if (reqPath.endsWith(".png")) mime = "image/png";
            else if (reqPath.endsWith(".ico")) mime = "image/x-icon";
            else if (reqPath.endsWith(".fbx")) mime = "application/octet-stream";
            else if (reqPath.endsWith(".glb")) mime = "model/gltf-binary";
            else if (reqPath.endsWith(".gltf")) mime = "model/gltf+json";

            byte[] rawBytes = Files.readAllBytes(filePath);
            boolean useGzip = isCompressibleText && rawBytes.length >= GZIP_MIN_BYTES && acceptsGzip(ex);
            String etag = computeETag(rawBytes, useGzip);

            ex.getResponseHeaders().set("Content-Type", mime);
            ex.getResponseHeaders().set("ETag", etag);
            if (isCompressibleText) {
                ex.getResponseHeaders().set("Vary", "Accept-Encoding");
            }
            if (isHtml) {
                ex.getResponseHeaders().set("Cache-Control", "no-cache");
            } else {
                ex.getResponseHeaders().set("Cache-Control", "public, max-age=" + STATIC_MAX_AGE_SEC);
                String expiresHttp = DateTimeFormatter.RFC_1123_DATE_TIME
                    .format(Instant.now().plusSeconds(STATIC_MAX_AGE_SEC).atOffset(ZoneOffset.UTC));
                ex.getResponseHeaders().set("Expires", expiresHttp);
            }

            String ifNoneMatch = ex.getRequestHeaders().getFirst("If-None-Match");
            if (ifNoneMatch != null && (ifNoneMatch.trim().equals(etag) || ifNoneMatch.contains(etag))) {
                ex.sendResponseHeaders(304, -1);
                ex.close();
                return;
            }

            if ("HEAD".equalsIgnoreCase(ex.getRequestMethod())) {
                if (useGzip) ex.getResponseHeaders().set("Content-Encoding", "gzip");
                ex.sendResponseHeaders(200, -1);
                ex.close();
                return;
            }

            byte[] outBytes = useGzip ? gzipCompress(rawBytes) : rawBytes;
            if (useGzip) {
                ex.getResponseHeaders().set("Content-Encoding", "gzip");
            }
            ex.sendResponseHeaders(200, outBytes.length);
            try (OutputStream os = ex.getResponseBody()) {
                os.write(outBytes);
            }
            ex.close();
        }
    }

    static class ApiHandler implements HttpHandler {
        private static final Set<String> POST_ACTIONS = Set.of(
            "login", "logout", "industries", "edit-aqi", "add-aqi", "sync-batch",
            "add-station", "delete-station", "add-industry", "edit-industry", "delete-industry", "audit"
        );
        private static final Set<String> AUTH_ACTIONS = Set.of(
            "industries", "edit-aqi", "add-aqi", "sync-batch",
            "add-station", "delete-station", "add-industry", "edit-industry", "delete-industry", "audit"
        );

        private final String action;

        ApiHandler(String action) {
            this.action = action;
        }

        private static void appendIndexedParams(List<String> args, Map<String, String> p, String prefix, int count, String fallback) {
            for (int i = 0; i < count; i++) {
                args.add(cleanNum(p.get(prefix + i), fallback));
            }
        }

        private String handleLogin(HttpExchange ex, Map<String, String> params, int[] outStatus) throws Exception {
            String ip = getClientIp(ex);
            if (isLoginBlocked(ip)) {
                outStatus[0] = 429;
                return jsonError("Too many failed login attempts. Please wait 60 seconds.");
            }
            String pass = cleanPass(params.get("pass"));
            if (pass.isEmpty()) {
                outStatus[0] = 401;
                return jsonError("Password is required.");
            }
            String cResp = runCJson("login", pass);
            if (cResp.contains("\"ok\":true")) {
                clearLoginFailures(ip);
                String newToken = generateSessionToken();
                storeSession(newToken, pass);
                ex.getResponseHeaders().add("Set-Cookie",
                    "aqi_session=" + newToken + "; HttpOnly; SameSite=Lax; Path=/");
                return "{\"ok\":true,\"token\":\"" + newToken + "\"}";
            }
            recordLoginFailure(ip);
            outStatus[0] = 401;
            return cResp;
        }

        public void handle(HttpExchange ex) throws IOException {
            addSecurityHeaders(ex, true);
            if (POST_ACTIONS.contains(action) && !"POST".equalsIgnoreCase(ex.getRequestMethod())) {
                ex.getResponseHeaders().set("Allow", "POST");
                sendJson(ex, 405, jsonError("POST method required."));
                return;
            }

            int status = 200;
            String response;
            try {
                String body = readBoundedBody(ex, MAX_BODY_BYTES);
                String query = ex.getRequestURI().getRawQuery();
                Map<String, String> params = parseParams(body.isEmpty() ? query : body);
                String token = extractSessionToken(ex, params);

                if ("session".equals(action)) {
                    boolean authenticated = getSessionPassword(token) != null;
                    response = "{\"ok\":true,\"authenticated\":" + authenticated + "}";
                } else if ("login".equals(action)) {
                    int[] statusRef = new int[]{200};
                    response = handleLogin(ex, params, statusRef);
                    status = statusRef[0];
                } else if ("logout".equals(action)) {
                    if (!token.isEmpty()) ACTIVE_SESSIONS.remove(token);
                    ex.getResponseHeaders().add("Set-Cookie",
                        "aqi_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0");
                    response = "{\"ok\":true}";
                } else {
                    String authPass = getSessionPassword(token);
                    if (authPass == null) authPass = cleanPass(params.get("pass"));

                    if (AUTH_ACTIONS.contains(action) && authPass.isEmpty()) {
                        status = 401;
                        response = jsonError("Unauthorized. Please log in.");
                    } else {
                        response = dispatch(params, authPass);
                        if (AUTH_ACTIONS.contains(action) && response.contains("\"Unauthorized.\"")) {
                            status = 401;
                        }
                    }
                }
            } catch (PayloadTooLargeException e) {
                status = 413;
                response = jsonError(e.getMessage());
            } catch (Exception e) {
                status = 500;
                response = jsonError(e.getMessage() == null ? "Server error" : e.getMessage());
            }

            sendJson(ex, status, response);
        }

        private String dispatch(Map<String, String> p, String pass) throws Exception {
            switch (action) {
                case "report": {
                    String city = cleanLine(p.get("city"));
                    if (!city.isEmpty() && !"ALL".equalsIgnoreCase(city)) {
                        return runCJson("report", city);
                    }
                    return runCJson("report");
                }

                case "detail":
                    return runCJson("detail", cleanNum(p.get("id"), "-1"));

                case "alerts":
                    return runCJson("alerts");

                case "history":
                    return runCJson("history", cleanNum(p.get("id"), "-1"));

                case "industries":
                    return runCJson("industries", pass);

                case "edit-aqi":
                case "add-aqi": {
                    List<String> args = new ArrayList<>();
                    args.add(action);
                    args.add(pass);
                    args.add(cleanNum(p.get("id"), "-1"));
                    args.add(cleanToken(p.get("date"), "24-11-2026"));
                    args.add(cleanNum(p.get("hours"), "24"));
                    appendIndexedParams(args, p, "p", 8, "-1");
                    return runCJson(args.toArray(new String[0]));
                }

                case "sync-batch": {
                    int count = cleanInt(p.get("count"), 0);
                    if (count <= 0 || count > 200) {
                        return jsonError("Invalid batch count.");
                    }
                    List<String> args = new ArrayList<>();
                    args.add("sync-batch");
                    args.add(pass);
                    args.add(cleanToken(p.get("date"), "24-11-2026"));
                    args.add(cleanNum(p.get("hours"), "24"));
                    for (int idx = 0; idx < count; idx++) {
                        args.add(cleanNum(p.get("id_" + idx), "-1"));
                        appendIndexedParams(args, p, "p_" + idx + "_", 8, "-1");
                    }
                    return runCJson(args.toArray(new String[0]));
                }

                case "add-station": {
                    String id = cleanNum(p.get("id"), "-1");
                    String name = cleanLine(p.get("name"));
                    String city = cleanLine(p.get("city"));
                    if (name.isEmpty() || city.isEmpty()) {
                        return jsonError("Station name and city are required.");
                    }
                    return runCJson("add-station", pass, id, name, city);
                }

                case "delete-station":
                case "delete-industry":
                    return runCJson(action, pass, cleanNum(p.get("id"), "-1"));

                case "add-industry":
                case "edit-industry": {
                    String id = cleanNum(p.get("id"), "-1");
                    String name = cleanLine(p.get("name"));
                    String zone = cleanLine(p.get("zone"));
                    String rate = cleanNum(p.get("rate"), "500");
                    if (name.isEmpty() || zone.isEmpty()) {
                        return jsonError("Industry name and zone are required.");
                    }
                    List<String> args = new ArrayList<>();
                    args.add(action);
                    args.add(pass);
                    args.add(id);
                    args.add(name);
                    args.add(zone);
                    appendIndexedParams(args, p, "l", 5, "100");
                    args.add(rate);
                    return runCJson(args.toArray(new String[0]));
                }

                case "audit": {
                    List<String> args = new ArrayList<>();
                    args.add("audit");
                    args.add(pass);
                    args.add(cleanNum(p.get("id"), "-1"));
                    args.add(cleanToken(p.get("date"), "24-11-2026"));
                    appendIndexedParams(args, p, "m", 5, "0");
                    return runCJson(args.toArray(new String[0]));
                }

                default:
                    return jsonError("Unknown action.");
            }
        }
    }
}