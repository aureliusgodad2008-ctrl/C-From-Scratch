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

    private static synchronized String runCBackend(String stdinData) throws Exception {
        File exe = new File(getExecutablePath());
        if (!exe.exists()) {
            return "ERROR: Compiled C executable not found. Run 'gcc test.c -o aqi_system' first.";
        }

        ProcessBuilder pb = new ProcessBuilder(exe.getAbsolutePath());
        pb.redirectErrorStream(true);
        Process proc = pb.start();

        OutputStream os = proc.getOutputStream();
        os.write(stdinData.getBytes(StandardCharsets.UTF_8));
        os.flush();
        os.close();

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
            out.append("\n[Backend Warning: Process timed out and was stopped]\n");
        }
        reader.join(500);
        return out.toString();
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
                response = "ERROR: " + e.getMessage();
            }

            byte[] respBytes = response.getBytes(StandardCharsets.UTF_8);
            ex.getResponseHeaders().set("Content-Type", "text/plain; charset=utf-8");
            ex.sendResponseHeaders(status, respBytes.length);
            ex.getResponseBody().write(respBytes);
            ex.close();
        }

        private String dispatch(Map<String, String> p) throws Exception {
            String pass = cleanToken(p.get("pass"), "WRONG");

            switch (action) {
                case "report":
                    return runCBackend("2\n1\n5\n3\n");

                case "detail": {
                    String id = cleanNum(p.get("id"), "-1");
                    return runCBackend("2\n2\n" + id + "\n5\n3\n");
                }

                case "alerts":
                    return runCBackend("2\n3\n5\n3\n");

                case "history": {
                    String id = cleanNum(p.get("id"), "-1");
                    return runCBackend("2\n4\n" + id + "\n5\n3\n");
                }

                case "login": {
                    String out = runCBackend("1\n" + pass + "\n10\n5\n3\n");
                    if (out.contains("OFFICIAL / GOVT DASHBOARD") && !out.contains("Wrong password!")) {
                        return "LOGIN_OK\n" + out;
                    }
                    return "LOGIN_FAIL\n" + out;
                }

                case "industries":
                    return runCBackend("1\n" + pass + "\n7\n-999\n10\n5\n3\n");

                case "edit-aqi":
                case "add-aqi": {
                    String menuOpt = action.equals("edit-aqi") ? "3" : "4";
                    String id = cleanNum(p.get("id"), "-1");
                    String date = cleanToken(p.get("date"), "24-11-2026");
                    String hours = cleanNum(p.get("hours"), "24");
                    StringBuilder sb = new StringBuilder();
                    sb.append("1\n").append(pass).append("\n")
                      .append(menuOpt).append("\n")
                      .append(id).append("\n")
                      .append(date).append("\n")
                      .append(hours).append("\n");
                    for (int i = 0; i < 8; i++) {
                        sb.append(cleanNum(p.get("p" + i), "-1")).append("\n");
                    }
                    sb.append("10\n3\n");
                    return runCBackend(sb.toString());
                }

                case "add-station": {
                    String id = cleanNum(p.get("id"), "-1");
                    String name = cleanLine(p.get("name"));
                    String city = cleanLine(p.get("city"));
                    if (name.isEmpty() || city.isEmpty()) {
                        return "Error: Station name and city are required.";
                    }
                    String check = runCBackend("2\n2\n-999\n5\n3\n");
                    if (check.contains("[" + id + ":")) {
                        return "Error: Station ID already exists.";
                    }
                    String input = "1\n" + pass + "\n5\n" + id + "\n" + name + "\n" + city + "\n10\n3\n";
                    return runCBackend(input);
                }

                case "add-industry": {
                    String id = cleanNum(p.get("id"), "-1");
                    String name = cleanLine(p.get("name"));
                    String zone = cleanLine(p.get("zone"));
                    String rate = cleanNum(p.get("rate"), "500");
                    if (name.isEmpty() || zone.isEmpty()) {
                        return "Error: Industry name and zone are required.";
                    }
                    String check = runCBackend("1\n" + pass + "\n7\n-999\n10\n5\n3\n");
                    if (check.contains("[" + id + ":")) {
                        return "Error: Industry ID already exists.";
                    }
                    StringBuilder sb = new StringBuilder();
                    sb.append("1\n").append(pass).append("\n6\n")
                      .append(id).append("\n")
                      .append(name).append("\n")
                      .append(zone).append("\n");
                    for (int i = 0; i < 5; i++) {
                        sb.append(cleanNum(p.get("l" + i), "100")).append("\n");
                    }
                    sb.append(rate).append("\n10\n3\n");
                    return runCBackend(sb.toString());
                }

                case "audit": {
                    String id = cleanNum(p.get("id"), "-1");
                    String date = cleanToken(p.get("date"), "24-11-2026");
                    StringBuilder sb = new StringBuilder();
                    sb.append("1\n").append(pass).append("\n7\n")
                      .append(id).append("\n")
                      .append(date).append("\n");
                    for (int i = 0; i < 5; i++) {
                        sb.append(cleanNum(p.get("m" + i), "0")).append("\n");
                    }
                    sb.append("10\n3\n");
                    return runCBackend(sb.toString());
                }

                default:
                    return "Unknown action.";
            }
        }
    }
}