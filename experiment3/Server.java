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
import java.security.SecureRandom;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

/*
 * Server.java — Zero-Dependency Java 21 HTTP Bridge for Mumbai AQI Auditor
 *
 * Role in the 4-Tier Architecture:
 *   1. Serves static frontend assets strictly from ./public/ (prevents exposing .c/.java/.DAT files).
 *   2. Exposes /health for Docker/cloud uptime checks (also supports `java Server --health`).
 *   3. Manages HttpOnly session tokens in memory using SecureRandom after C verifies login.
 *   4. Bridges /api/* requests to the compiled C binary (`aqi_system --json <cmd> ...`) via ProcessBuilder.
 */
public class Server {

    /* Root folder for web assets; StaticHandler rejects paths resolving outside this directory */
    private static final Path PUBLIC_ROOT = Paths.get("public").toAbsolutePath().normalize();

    /* Thread-safe map of active session tokens -> verified password (cleared on logout/restart) */
    private static final Map<String, String> ACTIVE_SESSIONS = new ConcurrentHashMap<>();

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

    /* Adds standard defensive security headers (and disables caching for live /api/* JSON) */
    private static void addSecurityHeaders(HttpExchange ex, boolean isApi) {
        ex.getResponseHeaders().set("X-Content-Type-Options", "nosniff");
        ex.getResponseHeaders().set("X-Frame-Options", "SAMEORIGIN");
        if (isApi) {
            ex.getResponseHeaders().set("Cache-Control", "no-store");
        }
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

    private static String cleanPass(String s) {
        if (s == null) return "";
        return s.replace("\r", "").replace("\n", "");
    }

    private static String generateSessionToken() {
        byte[] bytes = new byte[24];
        SECURE_RANDOM.nextBytes(bytes);
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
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

    /* Serves static HTML/CSS/JS files strictly inside ./public/ (blocks ../ traversal & source/DAT access) */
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

            String mime = "text/plain; charset=utf-8";
            if (reqPath.endsWith(".html")) mime = "text/html; charset=utf-8";
            else if (reqPath.endsWith(".css")) mime = "text/css; charset=utf-8";
            else if (reqPath.endsWith(".js")) mime = "application/javascript; charset=utf-8";
            else if (reqPath.endsWith(".json")) mime = "application/json; charset=utf-8";
            else if (reqPath.endsWith(".svg")) mime = "image/svg+xml";
            else if (reqPath.endsWith(".png")) mime = "image/png";
            else if (reqPath.endsWith(".ico")) mime = "image/x-icon";

            byte[] bytes = Files.readAllBytes(filePath);
            ex.getResponseHeaders().set("Content-Type", mime);
            ex.sendResponseHeaders(200, bytes.length);
            ex.getResponseBody().write(bytes);
            ex.close();
        }
    }

    static class ApiHandler implements HttpHandler {
        private final String action;

        ApiHandler(String action) {
            this.action = action;
        }

        private boolean requiresPost() {
            return action.equals("login") || action.equals("logout") ||
                   action.equals("industries") || action.equals("edit-aqi") ||
                   action.equals("add-aqi") || action.equals("sync-batch") ||
                   action.equals("add-station") || action.equals("delete-station") ||
                   action.equals("add-industry") || action.equals("edit-industry") ||
                   action.equals("delete-industry") || action.equals("audit");
        }

        private boolean requiresOfficialAuth() {
            return action.equals("industries") || action.equals("edit-aqi") ||
                   action.equals("add-aqi") || action.equals("sync-batch") ||
                   action.equals("add-station") || action.equals("delete-station") ||
                   action.equals("add-industry") || action.equals("edit-industry") ||
                   action.equals("delete-industry") || action.equals("audit");
        }

        public void handle(HttpExchange ex) throws IOException {
            addSecurityHeaders(ex, true);
            if (requiresPost() && !"POST".equalsIgnoreCase(ex.getRequestMethod())) {
                byte[] msg = "{\"ok\":false,\"error\":\"POST method required.\"}".getBytes(StandardCharsets.UTF_8);
                ex.getResponseHeaders().set("Content-Type", "application/json; charset=utf-8");
                ex.getResponseHeaders().set("Allow", "POST");
                ex.sendResponseHeaders(405, msg.length);
                ex.getResponseBody().write(msg);
                ex.close();
                return;
            }

            String query = ex.getRequestURI().getRawQuery();
            ByteArrayOutputStream baos = new ByteArrayOutputStream();
            InputStream is = ex.getRequestBody();
            byte[] buf = new byte[1024];
            int len;
            while ((len = is.read(buf)) != -1) {
                baos.write(buf, 0, len);
            }
            String body = new String(baos.toByteArray(), StandardCharsets.UTF_8);
            Map<String, String> params = parseParams(body.isEmpty() ? query : body);
            String token = extractSessionToken(ex, params);

            int status = 200;
            String response;
            try {
                if (action.equals("login")) {
                    String pass = cleanPass(params.get("pass"));
                    if (pass.isEmpty()) {
                        status = 401;
                        response = "{\"ok\":false,\"error\":\"Password is required.\"}";
                    } else {
                        String cResp = runCJson("login", pass);
                        if (cResp.contains("\"ok\":true")) {
                            String newToken = generateSessionToken();
                            ACTIVE_SESSIONS.put(newToken, pass);
                            ex.getResponseHeaders().add("Set-Cookie",
                                "aqi_session=" + newToken + "; HttpOnly; SameSite=Lax; Path=/");
                            response = "{\"ok\":true,\"token\":\"" + newToken + "\"}";
                        } else {
                            status = 401;
                            response = cResp;
                        }
                    }
                } else if (action.equals("logout")) {
                    if (!token.isEmpty()) ACTIVE_SESSIONS.remove(token);
                    ex.getResponseHeaders().add("Set-Cookie",
                        "aqi_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0");
                    response = "{\"ok\":true}";
                } else {
                    String authPass = ACTIVE_SESSIONS.get(token);
                    if (authPass == null) authPass = cleanPass(params.get("pass"));

                    if (requiresOfficialAuth() && authPass.isEmpty()) {
                        status = 401;
                        response = "{\"ok\":false,\"error\":\"Unauthorized. Please log in.\"}";
                    } else {
                        response = dispatch(params, authPass);
                        if (requiresOfficialAuth() && response.contains("\"Unauthorized.\"")) {
                            status = 401;
                        }
                    }
                }
            } catch (Exception e) {
                status = 500;
                String msg = e.getMessage() == null ? "Server error" : e.getMessage().replace("\"", "'");
                response = "{\"ok\":false,\"error\":\"" + msg + "\"}";
            }

            byte[] respBytes = response.getBytes(StandardCharsets.UTF_8);
            ex.getResponseHeaders().set("Content-Type", "application/json; charset=utf-8");
            ex.sendResponseHeaders(status, respBytes.length);
            ex.getResponseBody().write(respBytes);
            ex.close();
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
                    for (int i = 0; i < 8; i++) {
                        args.add(cleanNum(p.get("p" + i), "-1"));
                    }
                    return runCJson(args.toArray(new String[0]));
                }

                case "sync-batch": {
                    int count = cleanInt(p.get("count"), 0);
                    if (count <= 0 || count > 200) {
                        return "{\"ok\":false,\"error\":\"Invalid batch count.\"}";
                    }
                    List<String> args = new ArrayList<>();
                    args.add("sync-batch");
                    args.add(pass);
                    args.add(cleanToken(p.get("date"), "24-11-2026"));
                    args.add(cleanNum(p.get("hours"), "24"));
                    for (int idx = 0; idx < count; idx++) {
                        args.add(cleanNum(p.get("id_" + idx), "-1"));
                        for (int j = 0; j < 8; j++) {
                            args.add(cleanNum(p.get("p_" + idx + "_" + j), "-1"));
                        }
                    }
                    return runCJson(args.toArray(new String[0]));
                }

                case "add-station": {
                    String id = cleanNum(p.get("id"), "-1");
                    String name = cleanLine(p.get("name"));
                    String city = cleanLine(p.get("city"));
                    if (name.isEmpty() || city.isEmpty()) {
                        return "{\"ok\":false,\"error\":\"Station name and city are required.\"}";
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
                        return "{\"ok\":false,\"error\":\"Industry name and zone are required.\"}";
                    }
                    List<String> args = new ArrayList<>();
                    args.add(action);
                    args.add(pass);
                    args.add(id);
                    args.add(name);
                    args.add(zone);
                    for (int i = 0; i < 5; i++) {
                        args.add(cleanNum(p.get("l" + i), "100"));
                    }
                    args.add(rate);
                    return runCJson(args.toArray(new String[0]));
                }

                case "audit": {
                    List<String> args = new ArrayList<>();
                    args.add("audit");
                    args.add(pass);
                    args.add(cleanNum(p.get("id"), "-1"));
                    args.add(cleanToken(p.get("date"), "24-11-2026"));
                    for (int i = 0; i < 5; i++) {
                        args.add(cleanNum(p.get("m" + i), "0"));
                    }
                    return runCJson(args.toArray(new String[0]));
                }

                default:
                    return "{\"ok\":false,\"error\":\"Unknown action.\"}";
            }
        }
    }
}