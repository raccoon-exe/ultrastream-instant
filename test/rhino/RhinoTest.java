import org.mozilla.javascript.*;
import java.io.*;
import java.net.*;
import java.net.http.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.time.Duration;
import java.util.*;
import java.util.concurrent.*;

public class RhinoTest {
    static final Map<String, String> SHARED_STORAGE = new ConcurrentHashMap<>();
    static final ExecutorService POOL = Executors.newCachedThreadPool();

    public static class MockHost {
        private final String prelude;
        private final String script;
        private final boolean isChild;
        private final HttpClient http = HttpClient.newBuilder()
            .followRedirects(HttpClient.Redirect.NEVER)
            .connectTimeout(Duration.ofSeconds(4))
            .build();

        MockHost(String prelude, String script, boolean isChild) {
            this.prelude = prelude;
            this.script = script;
            this.isChild = isChild;
        }

        public String locale() { return "en-US"; }
        public String info() { return "{\"id\":\"io.ultrastream.instant\",\"name\":\"UltraStream Instant\",\"version\":\"4.1.0\"}"; }
        public String spotifyMethods() { return "{}"; }
        public void mayProvide(String hook) {}
        public void mayListen(String event) {}
        public String storageGet(String k) { return SHARED_STORAGE.get(k); }
        public void storageSet(String k, String v) { SHARED_STORAGE.put(k, v); }
        public void storageRemove(String k) { SHARED_STORAGE.remove(k); }
        public String setting(String k) { return null; }
        public String nowPlaying() { return "null"; }
        public boolean control(String op, double arg) { return false; }
        public void log(String s) { System.out.println("  [RHINO LOG] " + s); }
        public String util(String op, String arg) { return ""; }

        public String http(String reqJson) {
            // Simple JSON extractor (good enough for live Rhino smoke test)
            try {
                String url = extractStr(reqJson, "url");
                String method = extractStr(reqJson, "method");
                if (method == null) method = "GET";
                String body = extractStr(reqJson, "body");
                HttpRequest.Builder b = HttpRequest.newBuilder(URI.create(url))
                    .timeout(Duration.ofMillis(3000));
                if (reqJson.contains("\"Range\":\"bytes=0-63\"")) b.header("Range", "bytes=0-63");
                if (reqJson.contains("application/json")) b.header("Content-Type", "application/json");
                if (reqJson.contains("X-Goog-Api-Format-Version")) b.header("X-Goog-Api-Format-Version", "2");
                b.header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/134.0.0.0 Safari/537.36");
                if ("POST".equals(method) && body != null) {
                    b.POST(HttpRequest.BodyPublishers.ofString(body));
                } else {
                    b.GET();
                }
                HttpResponse<byte[]> resp = http.send(b.build(), HttpResponse.BodyHandlers.ofByteArray());
                StringBuilder hdrs = new StringBuilder("{");
                boolean first = true;
                for (Map.Entry<String, List<String>> e : resp.headers().map().entrySet()) {
                    if (e.getKey().startsWith(":")) continue;
                    if (!first) hdrs.append(",");
                    first = false;
                    hdrs.append(quote(e.getKey().toLowerCase())).append(":").append(quote(String.join(", ", e.getValue())));
                }
                hdrs.append("}");
                String bStr = new String(resp.body(), 0, Math.min(resp.body().length, 2_000_000), StandardCharsets.ISO_8859_1);
                return "{\"status\":" + resp.statusCode() + ",\"headers\":" + hdrs + ",\"body\":" + quote(bStr) + "}";
            } catch (Exception e) {
                throw new RuntimeException("http: " + e.getMessage());
            }
        }

        public String httpAll(String arrJson) {
            return "[]";
        }

        public String sourceRace(String hook, String queryJson, String lanesJson) {
            if (isChild) throw new RuntimeException("nested race");
            String inner = lanesJson.replaceAll("[\\[\\]\"\\s]", "");
            String[] lanes = inner.split(",");
            ExecutorCompletionService<String> ecs = new ExecutorCompletionService<>(POOL);
            List<Future<String>> futs = new ArrayList<>();
            for (String lane : lanes) {
                futs.add(ecs.submit(() -> {
                    String q = queryJson.substring(0, queryJson.length() - 1) + ",\"source\":" + quote(lane) + "}";
                    return runInRhino(prelude, script, true, "hook", hook, q);
                }));
            }
            try {
                for (int i = 0; i < futs.size(); i++) {
                    Future<String> f = ecs.poll(12, TimeUnit.SECONDS);
                    if (f == null) break;
                    String res = f.get();
                    if (res != null && !res.equals("null")) {
                        return res;
                    }
                }
                return null;
            } catch (Exception e) {
                return null;
            } finally {
                for (Future<String> f : futs) f.cancel(true);
            }
        }
    }

    static String runInRhino(String prelude, String script, boolean isChild, String kind, String name, String argsJson) {
        Context cx = Context.enter();
        try {
            cx.setLanguageVersion(Context.VERSION_ES6);
            cx.setOptimizationLevel(-1); // interpreted mode, exact match to Android!
            Scriptable scope = cx.initSafeStandardObjects();
            MockHost host = new MockHost(prelude, script, isChild);
            ScriptableObject.putProperty(scope, "__host", Context.javaToJS(host, scope));
            cx.evaluateString(scope, prelude, "prelude.js", 1, null);
            cx.evaluateString(scope, script, "main.js", 1, null);
            Function dispatch = (Function) ScriptableObject.getProperty(scope, "__dispatch");
            Object res = dispatch.call(cx, scope, scope, new Object[]{kind, name, argsJson});
            return res == null || res == Undefined.instance ? null : Context.toString(res);
        } finally {
            Context.exit();
        }
    }

    static String extractStr(String json, String key) {
        String pat = "\"" + key + "\":\"";
        int idx = json.indexOf(pat);
        if (idx < 0) return null;
        idx += pat.length();
        StringBuilder sb = new StringBuilder();
        boolean esc = false;
        for (int i = idx; i < json.length(); i++) {
            char c = json.charAt(i);
            if (esc) {
                if (c == 'n') sb.append('\n');
                else if (c == 'r') sb.append('\r');
                else if (c == 't') sb.append('\t');
                else sb.append(c);
                esc = false;
            } else if (c == '\\') {
                esc = true;
            } else if (c == '"') {
                break;
            } else {
                sb.append(c);
            }
        }
        return sb.toString();
    }

    static String quote(String s) {
        StringBuilder sb = new StringBuilder("\"");
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == '\\') sb.append("\\\\");
            else if (c == '"') sb.append("\\\"");
            else if (c == '\n') sb.append("\\n");
            else if (c == '\r') sb.append("\\r");
            else if (c == '\t') sb.append("\\t");
            else if (c < 0x20) sb.append(String.format("\\u%04x", (int) c));
            else sb.append(c);
        }
        return sb.append("\"").toString();
    }

    public static void main(String[] args) throws Exception {
        String prelude = Files.readString(Path.of("/home/antigravity/ultrastream-instant/repos/Revera/base/extensions/src/main/resources/app/myspoti/extensions/prelude.js"));
        String script = Files.readString(Path.of("/home/antigravity/ultrastream-instant/pkg/main.js"));

        System.out.println("=== REAL MOZILLA RHINO 1.8.1 + REVERA PRELUDE.JS TEST ===");
        String status = runInRhino(prelude, script, false, "hook", "status", "null");
        System.out.println("1. status hook: " + status);
        if (status == null || !status.contains("\"live\":true")) throw new AssertionError("Bad status: " + status);

        long t0 = System.currentTimeMillis();
        String kes = runInRhino(prelude, script, false, "hook", "audio-source",
            "{\"id\":\"k1\",\"uri\":\"spotify:track:k1\",\"title\":\"Kesariya\",\"artist\":\"Pritam\",\"artists\":[\"Pritam\",\"Arijit Singh\"],\"durationMs\":268000}");
        long dt = System.currentTimeMillis() - t0;
        System.out.println("2. audio-source (Kesariya via real sources.race): " + dt + "ms -> " + kes);
        if (kes == null || !kes.contains("saavncdn.com")) throw new AssertionError("Expected live JioSaavn URL in Rhino!");

        // Also test direct download-source fallback
        long t1 = System.currentTimeMillis();
        String dl = runInRhino(prelude, script, false, "hook", "download-source",
            "{\"id\":\"k1\",\"uri\":\"spotify:track:k1\",\"title\":\"Kesariya\",\"artist\":\"Pritam\",\"artists\":[\"Pritam\",\"Arijit Singh\"],\"durationMs\":268000,\"quality\":\"hi-res\"}");
        long dt1 = System.currentTimeMillis() - t1;
        System.out.println("3. download-source (Kesariya via real sources.race): " + dt1 + "ms -> " + dl);
        if (dl == null || !dl.contains("saavncdn.com")) throw new AssertionError("Expected live JioSaavn download in Rhino!");

        System.out.println("ALL REAL RHINO 1.8.1 TESTS PASSED!");
        POOL.shutdownNow();
    }
}
