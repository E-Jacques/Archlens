package dev.archlens.mobile;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;
import android.webkit.WebResourceResponse;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeSet;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Relaie des lectures vers les forges connues. Le jeton est ajouté ici : la page ne le voit pas, et ne peut rien écrire. */
final class Forges {
    /** Ce qui est propre à chaque forge. Les listes sont celles de `packages/forges`. */
    private enum Kind {
        github("application/vnd.github+json", "(user|user/repos|repos/[^/?]+/[^/?]+(/(pulls|commits|compare|tarball)(/[^?]*)?)?)(\\?.*)?"),
        gitlab("*/*", "(user|projects|projects/[^/?]+(/(merge_requests(/\\d+(/diffs)?)?|repository/(archive\\.tar\\.gz|commits/[^/?]+)))?)(\\?.*)?");

        final String accept;
        final Pattern allowed;
        Kind(String accept, String allowed) { this.accept = accept; this.allowed = Pattern.compile(allowed); }
    }

    /** Une forge à son adresse, sans `https://` : « gitlab.com », « acme.fr/gitlab ». */
    private static final class Forge {
        final Kind kind;
        final String id;
        final boolean added;
        Forge(Kind kind, String id, boolean added) { this.kind = kind; this.id = id; this.added = added; }
        String api() { return kind == Kind.github ? BuildConfig.API : "https://" + id + "/api/v4/"; }
        String host() { return id.split("[:/]")[0]; }
    }

    private static final Pattern ID = Pattern.compile("[a-z0-9][a-z0-9.-]*(:\\d{1,5})?(/[\\w.-]+)*");
    private static final Pattern DOTS = Pattern.compile("(^|/)\\.{1,2}(/|$)");
    private static final String[] KEPT = {"link", "x-ratelimit-remaining", "x-ratelimit-reset", "ratelimit-reset"};
    private static final String HTTPS = "https://", ADDED = "gitlab";

    private final SharedPreferences prefs;
    private final Vault vault;

    Forges(Context c, Vault vault) { prefs = c.getSharedPreferences("forges", Context.MODE_PRIVATE); this.vault = vault; }

    private List<Forge> all() {
        List<Forge> out = new ArrayList<>();
        out.add(new Forge(Kind.github, "github.com", false));
        out.add(new Forge(Kind.gitlab, "gitlab.com", false));
        for (String id : new TreeSet<>(prefs.getStringSet(ADDED, new TreeSet<>()))) out.add(new Forge(Kind.gitlab, id, true));
        return out;
    }

    private Forge find(String id) {
        for (Forge f : all()) if (f.id.equals(id)) return f;
        return null;
    }

    boolean known(String id) { return find(id) != null; }

    /** Vrai si un lien vers cet hôte peut s'ouvrir dans le navigateur. */
    boolean hosts(String host) {
        for (Forge f : all()) if (f.host().equals(host)) return true;
        return false;
    }

    String json() {
        JSONArray out = new JSONArray();
        try {
            for (Forge f : all()) out.put(new JSONObject().put("kind", f.kind.name()).put("url", HTTPS + f.id).put("connected", vault.get(f.id) != null).put("added", f.added));
        } catch (JSONException e) {
            throw new IllegalStateException(e);
        }
        return out.toString();
    }

    /** L'identifiant d'un GitLab à cette adresse, ou null si elle ne convient pas. Seul https est permis. */
    static String idOf(String kind, String url) {
        if (!ADDED.equals(kind) || !url.startsWith(HTTPS)) return null;
        String id = url.substring(HTTPS.length());
        return ID.matcher(id).matches() && !DOTS.matcher(id).find() ? id : null;
    }

    synchronized void add(String id) {
        TreeSet<String> ids = new TreeSet<>(prefs.getStringSet(ADDED, new TreeSet<>()));
        if (ids.add(id)) prefs.edit().putStringSet(ADDED, ids).apply();
    }

    synchronized void remove(String id) {
        TreeSet<String> ids = new TreeSet<>(prefs.getStringSet(ADDED, new TreeSet<>()));
        if (ids.remove(id)) prefs.edit().putStringSet(ADDED, ids).apply();
        vault.clear(id);
    }

    private static boolean allowed(Kind kind, String path) {
        return kind.allowed.matcher(path).matches() && !DOTS.matcher(Uri.decode(path.split("\\?")[0])).find();
    }

    /** `path` : « gitlab.com/projects/… », le nom de la forge étant codé comme un seul segment. */
    WebResourceResponse get(String path) {
        int cut = path.indexOf('/');
        Forge f = cut < 0 ? null : find(Uri.decode(path.substring(0, cut)));
        String rest = path.substring(cut + 1);
        if (f == null || !allowed(f.kind, rest)) return reply(403, "text/plain", new HashMap<>(), empty());
        String token = vault.get(f.id);
        try {
            URL api = new URL(f.api());
            HttpURLConnection c = open(new URL(f.api() + rest), f.kind, token);
            int code = c.getResponseCode();
            // Chez GitHub, une archive est servie par un autre hôte : l'adresse porte sa propre autorisation, le jeton n'y va pas.
            for (int hops = 0; code >= 300 && code < 400 && hops < 4; hops++) {
                URL to = new URL(c.getURL(), c.getHeaderField("Location"));
                c.disconnect();
                boolean same = to.getAuthority().equals(api.getAuthority());
                if (!to.getProtocol().equals("https") || !(same || f.kind == Kind.github && to.getHost().equals("codeload.github.com"))) throw new IOException("redirection inattendue");
                c = open(to, f.kind, same ? token : null);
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

    private static HttpURLConnection open(URL url, Kind kind, String token) throws IOException {
        HttpURLConnection c = (HttpURLConnection) url.openConnection();
        c.setInstanceFollowRedirects(false);
        c.setConnectTimeout(15_000);
        c.setReadTimeout(60_000);
        c.setRequestProperty("Accept", kind.accept);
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
