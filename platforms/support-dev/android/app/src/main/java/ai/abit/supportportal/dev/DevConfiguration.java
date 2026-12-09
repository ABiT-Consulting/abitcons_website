package ai.abit.supportportal.dev;

import android.content.Context;
import org.json.JSONArray;
import org.json.JSONObject;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Instant;
import java.util.HashSet;
import java.util.Arrays;
import java.io.ByteArrayOutputStream;
import java.util.Set;

final class DevConfiguration {
    final URI origin;
    final String startUrl;
    final String environment;
    final Set<String> externalOrigins;
    private DevConfiguration(URI origin, String startUrl, Set<String> external, String environment) {
        this.origin = origin; this.startUrl = startUrl; this.externalOrigins = external; this.environment = environment;
    }
    static DevConfiguration load(Context context) throws Exception {
        byte[] bytes;
        try (java.io.InputStream stream = context.getAssets().open("configuration.json")) {
            ByteArrayOutputStream output = new ByteArrayOutputStream();
            byte[] buffer = new byte[4096]; int length;
            while ((length = stream.read(buffer)) != -1) {
                if (output.size() + length > 32768) throw new IllegalArgumentException("Support configuration too large");
                output.write(buffer,0,length);
            }
            bytes = output.toByteArray();
        }
        StringBuilder digest = new StringBuilder();
        for (byte value : MessageDigest.getInstance("SHA-256").digest(bytes))
            digest.append(String.format(java.util.Locale.ROOT, "%02x", value & 0xff));
        if (!digest.toString().equals(BuildConfig.SUPPORT_CONFIGURATION_SHA256))
            throw new IllegalArgumentException("Configuration differs from the compiled package profile");
        JSONObject config = new JSONObject(new String(bytes, StandardCharsets.UTF_8));
        boolean production = "PRODUCTION".equals(BuildConfig.SUPPORT_ENVIRONMENT);
        Set<String> allowed = new HashSet<>(Arrays.asList("schemaVersion", "environment", "reviewed", "applicationId", "origin", "startPath", "externalOrigins"));
        if (production) allowed.addAll(Arrays.asList("reviewId", "reviewedBy", "expiresAt"));
        for (java.util.Iterator<String> it = config.keys(); it.hasNext();) if (!allowed.contains(it.next()))
            throw new IllegalArgumentException("Unknown configuration field");
        if ((!production && !"DEV".equals(BuildConfig.SUPPORT_ENVIRONMENT)) ||
            config.getInt("schemaVersion") != 1 || !BuildConfig.SUPPORT_ENVIRONMENT.equals(config.getString("environment")) ||
            !Boolean.TRUE.equals(config.get("reviewed")) || !context.getPackageName().equals(BuildConfig.APPLICATION_ID) ||
            !BuildConfig.APPLICATION_ID.equals(config.getString("applicationId")) ||
            (!production && !"ai.abit.supportportal.dev".equals(BuildConfig.APPLICATION_ID)) ||
            (production && "ai.abit.supportportal.dev".equals(BuildConfig.APPLICATION_ID)))
            throw new IllegalArgumentException("Reviewed configuration must match this compiled Support identity");
        if (production) {
            for (String name : Arrays.asList("reviewId", "reviewedBy")) {
                String value = config.getString(name);
                if (value.isEmpty() || value.length() > 180 || !value.equals(value.trim()) || hasControl(value))
                    throw new IllegalArgumentException("Production review reference required");
            }
            if (!Instant.parse(config.getString("expiresAt")).isAfter(Instant.now()))
                throw new IllegalArgumentException("Production configuration review expired");
        }
        if (!BuildConfig.SUPPORT_ORIGIN.equals(config.getString("origin")))
            throw new IllegalArgumentException("Origin differs from the compiled package profile");
        URI origin = validateOrigin(config.getString("origin"), production);
        String path = config.getString("startPath");
        if (path.length() > 2048 || !path.startsWith("/") || path.startsWith("//") || path.contains("\\") || hasControl(path))
            throw new IllegalArgumentException("Same-origin start path required");
        URI start = origin.resolve(path);
        if (!key(origin).equals(key(start))) throw new IllegalArgumentException("Start path outside reviewed origin");
        JSONArray list = config.getJSONArray("externalOrigins");
        if (list.length() > 20) throw new IllegalArgumentException("External origin list too large");
        Set<String> external = new HashSet<>();
        for (int i = 0; i < list.length(); i++) {
            String key = key(validateOrigin(list.getString(i), production));
            if (key.equals(key(origin)) || !external.add(key)) throw new IllegalArgumentException("Duplicate external origin");
        }
        return new DevConfiguration(origin, start.toString(), external, BuildConfig.SUPPORT_ENVIRONMENT);
    }
    static boolean hasControl(String value) {
        for (int i=0;i<value.length();i++) if (value.charAt(i)<32 || value.charAt(i)==127) return true;
        return false;
    }
    static URI validateOrigin(String value) throws Exception { return validateOrigin(value, false); }
    static URI validateOrigin(String value, boolean production) throws Exception {
        if (value.length() > 2048 || !value.equals(value.trim()) || value.contains("\\") || value.contains(" ") || hasControl(value))
            throw new IllegalArgumentException("Invalid Support origin");
        URI uri = new URI(value);
        String host = uri.getHost();
        if (!"https".equals(uri.getScheme()) || host == null || host.endsWith(".") || uri.getRawUserInfo()!=null ||
            uri.getRawQuery()!=null || uri.getRawFragment()!=null ||
            !(uri.getPath()==null || uri.getPath().isEmpty() || uri.getPath().equals("/")) ||
            (!production && Arrays.asList("support.abit.ai","abitask.abit.ai","devpulse.abit.ai","erp.abit.ai").contains(host.toLowerCase(java.util.Locale.ROOT))) ||
            uri.getPort()==0 || uri.getPort()>65535)
            throw new IllegalArgumentException("Reviewed HTTPS origin required");
        return uri;
    }
    static String key(URI uri) {
        if (!"https".equals(uri.getScheme()) || uri.getHost()==null || uri.getRawUserInfo()!=null) return "";
        return "https://" + uri.getHost().toLowerCase(java.util.Locale.ROOT) + ":" + (uri.getPort()==-1 ? 443 : uri.getPort());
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
