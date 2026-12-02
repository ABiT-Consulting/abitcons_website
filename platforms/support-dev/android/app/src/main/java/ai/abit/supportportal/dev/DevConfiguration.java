package ai.abit.supportportal.dev;

import android.content.Context;
import org.json.JSONArray;
import org.json.JSONObject;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.HashSet;
import java.util.Arrays;
import java.io.ByteArrayOutputStream;
import java.util.Set;

final class DevConfiguration {
    final URI origin;
    final String startUrl;
    final Set<String> externalOrigins;
    private DevConfiguration(URI origin, String startUrl, Set<String> external) {
        this.origin = origin; this.startUrl = startUrl; this.externalOrigins = external;
    }
    static DevConfiguration load(Context context) throws Exception {
        byte[] bytes;
        try (java.io.InputStream stream = context.getAssets().open("configuration.json")) {
            ByteArrayOutputStream output = new ByteArrayOutputStream();
            byte[] buffer = new byte[4096]; int length;
            while ((length = stream.read(buffer)) != -1) {
                if (output.size() + length > 32768) throw new IllegalArgumentException("DEV configuration too large");
                output.write(buffer,0,length);
            }
            bytes = output.toByteArray();
        }
        if (bytes.length > 32768) throw new IllegalArgumentException("DEV configuration too large");
        JSONObject config = new JSONObject(new String(bytes, StandardCharsets.UTF_8));
        Set<String> allowed = new HashSet<>(Arrays.asList("schemaVersion", "environment", "reviewed", "applicationId", "origin", "startPath", "externalOrigins"));
        for (java.util.Iterator<String> it = config.keys(); it.hasNext();) if (!allowed.contains(it.next()))
            throw new IllegalArgumentException("Unknown configuration field");
        if (config.getInt("schemaVersion") != 1 || !"DEV".equals(config.getString("environment")) ||
            !Boolean.TRUE.equals(config.get("reviewed")) ||
            !"ai.abit.supportportal.dev".equals(config.getString("applicationId")))
            throw new IllegalArgumentException("Reviewed Support DEV identity required");
        URI origin = validateOrigin(config.getString("origin"));
        String path = config.getString("startPath");
        if (!path.startsWith("/") || path.startsWith("//") || path.contains("\\") || hasControl(path))
            throw new IllegalArgumentException("Same-origin start path required");
        URI start = origin.resolve(path);
        if (!key(origin).equals(key(start))) throw new IllegalArgumentException("Start path outside DEV origin");
        JSONArray list = config.getJSONArray("externalOrigins");
        if (list.length() > 20) throw new IllegalArgumentException("External origin list too large");
        Set<String> external = new HashSet<>();
        for (int i = 0; i < list.length(); i++) {
            String key = key(validateOrigin(list.getString(i)));
            if (key.equals(key(origin)) || !external.add(key)) throw new IllegalArgumentException("Duplicate external origin");
        }
        return new DevConfiguration(origin, start.toString(), external);
    }
    static boolean hasControl(String value) {
        for (int i=0;i<value.length();i++) if (value.charAt(i)<32 || value.charAt(i)==127) return true;
        return false;
    }
    static URI validateOrigin(String value) throws Exception {
        if (!value.equals(value.trim()) || value.contains("\\") || value.contains(" ") || hasControl(value))
            throw new IllegalArgumentException("Invalid DEV origin");
        URI uri = new URI(value);
        String host = uri.getHost();
        if (!"https".equals(uri.getScheme()) || host == null || host.endsWith(".") || uri.getRawUserInfo()!=null ||
            uri.getRawQuery()!=null || uri.getRawFragment()!=null ||
            !(uri.getPath()==null || uri.getPath().isEmpty() || uri.getPath().equals("/")) ||
            Arrays.asList("support.abit.ai","abitask.abit.ai","devpulse.abit.ai","erp.abit.ai").contains(host.toLowerCase()) ||
            uri.getPort()==0 || uri.getPort()>65535)
            throw new IllegalArgumentException("Reviewed HTTPS DEV origin required");
        return uri;
    }
    static String key(URI uri) {
        if (!"https".equals(uri.getScheme()) || uri.getHost()==null || uri.getRawUserInfo()!=null) return "";
        return "https://" + uri.getHost().toLowerCase() + ":" + (uri.getPort()==-1 ? 443 : uri.getPort());
    }
    boolean trusted(String value) {
        try { return !value.contains("\\") && !hasControl(value) && key(origin).equals(key(new URI(value))); }
        catch (Exception ignored) { return false; }
    }
    boolean external(String value) {
        try { return !value.contains("\\") && !hasControl(value) && externalOrigins.contains(key(new URI(value))); }
        catch (Exception ignored) { return false; }
    }
}
