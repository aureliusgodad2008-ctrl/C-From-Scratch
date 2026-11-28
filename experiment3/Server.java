import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpHandler;
import com.sun.net.httpserver.HttpServer;
import java.io.*;
import java.net.InetSocketAddress;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.*;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

public class Server {

    private static final Path PUBLIC_ROOT = Paths.get("public").toAbsolutePath().normalize();

    public static void main(String[] args) throws Exception {
        int port = Integer.parseInt(System.getenv().getOrDefault("PORT", "8080"));
        HttpServer server = HttpServer.create(new InetSocketAddress(port), 0);

        server.createContext("/", new StaticHandler());

        server.createContext("/api/report", new ApiHandler("report"));
        server.createContext("/api/detail", new ApiHandler("detail"));
        server.createContext("/api/history", new ApiHandler("history"));
        server.createContext("/api/alerts", new ApiHandler("alerts"));
        server.createContext("/api/login", new ApiHandler("login"));
        server.createContext("/api/industries", new ApiHandler("industries"));
        server.createContext("/api/edit-aqi", new ApiHandler("edit-aqi"));
        server.createContext("/api/add-aqi", new ApiHandler("add-aqi"));
        server.createContext("/api/add-station", new ApiHandler("add-station"));
        server.createContext("/api/add-industry", new ApiHandler("add-industry"));
        server.createContext("/api/audit", new ApiHandler("audit"));

        server.setExecutor(Executors.newFixedThreadPool(8));
        server.start();
        System.out.println("===================================================");
        System.out.println("  Server running at http://localhost:" + port);
        System.out.println("  Backend: " + getExecutablePath());
        System.out.println("  Press Ctrl + C to stop.");
        System.out.println("===================================================");
    }

    private static String getExecutablePath() {
        File winExe = new File("aqi_system.exe");
        if (winExe.exists()) return winExe.getAbsolutePath();
        File unixExe = new File("aqi_system");
        return unixExe.getAbsolutePath();
    }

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

    static class StaticHandler implements HttpHandler {
        public void handle(HttpExchange ex) throws IOException {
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

        public void handle(HttpExchange ex) throws IOException {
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

            int status = 200;
            String response;
            try {
                response = dispatch(params);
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

        private String dispatch(Map<String, String> p) throws Exception {
            String pass = cleanToken(p.get("pass"), "WRONG");

            switch (action) {
                case "report":
                    return runCJson("report");

                case "detail":
                    return runCJson("detail", cleanNum(p.get("id"), "-1"));

                case "alerts":
                    return runCJson("alerts");

                case "history":
                    return runCJson("history", cleanNum(p.get("id"), "-1"));

                case "login":
                    return runCJson("login", pass);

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

                case "add-station": {
                    String id = cleanNum(p.get("id"), "-1");
                    String name = cleanLine(p.get("name"));
                    String city = cleanLine(p.get("city"));
                    if (name.isEmpty() || city.isEmpty()) {
                        return "{\"ok\":false,\"error\":\"Station name and city are required.\"}";
                    }
                    return runCJson("add-station", pass, id, name, city);
                }

                case "add-industry": {
                    String id = cleanNum(p.get("id"), "-1");
                    String name = cleanLine(p.get("name"));
                    String zone = cleanLine(p.get("zone"));
                    String rate = cleanNum(p.get("rate"), "500");
                    if (name.isEmpty() || zone.isEmpty()) {
                        return "{\"ok\":false,\"error\":\"Industry name and zone are required.\"}";
                    }
                    List<String> args = new ArrayList<>();
                    args.add("add-industry");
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