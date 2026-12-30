package dev.archlens.mobile;

import android.webkit.WebResourceResponse;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.HashMap;
import java.util.Map;
import java.util.regex.Pattern;

/** Relaie des lectures vers api.github.com. Le jeton est ajouté ici : la page ne le voit pas, et ne peut rien écrire. */
final class GitHub {
    private static final Pattern ALLOWED = Pattern.compile("(user|user/repos|repos/[^/?]+/[^/?]+(/(pulls|commits|compare|tarball)(/[^?]*)?)?)(\\?.*)?");
    private static final String[] KEPT = {"link", "x-ratelimit-remaining", "x-ratelimit-reset"};

    private GitHub() {}

    static boolean allowed(String path) { return ALLOWED.matcher(path).matches() && !path.toLowerCase(java.util.Locale.ROOT).matches(".*(^|/)(\\.|%2e){1,2}(/|$).*"); }

    static WebResourceResponse get(String path, String token) {
        if (!allowed(path)) return reply(403, "text/plain", new HashMap<>(), empty());
        try {
            HttpURLConnection c = open(new URL(BuildConfig.API + path), token);
            int code = c.getResponseCode();
            // Une archive est servie par un autre hôte : l'adresse porte sa propre autorisation, le jeton n'y va pas.
            for (int hops = 0; code >= 300 && code < 400 && hops < 4; hops++) {
                URL to = new URL(c.getURL(), c.getHeaderField("Location"));
                c.disconnect();
                boolean api = to.getHost().equals("api.github.com");
                if (!to.getProtocol().equals("https") || !(api || to.getHost().equals("codeload.github.com"))) throw new IOException("redirection inattendue");
                c = open(to, api ? token : null);
                code = c.getResponseCode();
            }
            if (code >= 300 && code < 400) throw new IOException("trop de redirections");
            Map<String, String> headers = new HashMap<>();
            for (String k : KEPT) if (c.getHeaderField(k) != null) headers.put(k, c.getHeaderField(k));
            headers.put("Cache-Control", "no-store");
            InputStream body = code >= 400 ? c.getErrorStream() : c.getInputStream();
            String type = c.getContentType();
            return reply(code, type == null ? "application/octet-stream" : type.split(";")[0], headers, body == null ? empty() : body);
        } catch (IOException e) {
            return reply(599, "text/plain", new HashMap<>(), empty());
        }
    }

    private static HttpURLConnection open(URL url, String token) throws IOException {
        HttpURLConnection c = (HttpURLConnection) url.openConnection();
        c.setInstanceFollowRedirects(false);
        c.setConnectTimeout(15_000);
        c.setReadTimeout(60_000);
        c.setRequestProperty("Accept", "application/vnd.github+json");
        c.setRequestProperty("User-Agent", "archlens");
        if (url.getHost().equals("api.github.com")) c.setRequestProperty("X-GitHub-Api-Version", "2022-11-28");
        if (token != null) c.setRequestProperty("Authorization", "Bearer " + token);
        return c;
    }

    static InputStream empty() { return new ByteArrayInputStream(new byte[0]); }
    static WebResourceResponse reply(int code, String type, Map<String, String> headers, InputStream body) {
        return new WebResourceResponse(type, type.startsWith("text/") || type.contains("json") || type.contains("javascript") ? "utf-8" : null, code, code < 400 ? "OK" : "Erreur", headers, body);
    }
}
