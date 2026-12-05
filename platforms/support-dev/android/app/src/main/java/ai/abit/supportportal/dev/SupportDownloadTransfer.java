package ai.abit.supportportal.dev;

import java.io.IOException;
import java.io.OutputStream;
import java.net.URI;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Locale;
import java.util.concurrent.Executor;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.atomic.AtomicBoolean;

/** A bounded, ordered byte transfer. It has no URL, path, account or network access. */
final class SupportDownloadTransfer implements AutoCloseable {
    static final long MAX_BYTES = 512L * 1024L * 1024L;
    static final int MAX_CHUNK_BYTES = 48 * 1024;

    /** Keep ordinary cleanup ordered; a closed bridge may receive one late picker result. */
    static boolean dispatchCleanup(Executor worker, Runnable cleanup, AtomicBoolean fallbackStarted) {
        if (worker == null || cleanup == null || fallbackStarted == null)
            throw new IllegalArgumentException("A cleanup dispatcher is required.");
        try {
            worker.execute(cleanup);
            return true;
        } catch (RejectedExecutionException stopped) {
            if (!fallbackStarted.compareAndSet(false, true)) return false;
            try {
                Thread fallback = new Thread(cleanup, "support-download-late-cleanup");
                fallback.setDaemon(true);
                fallback.start();
                return true;
            } catch (RuntimeException unavailable) {
                return false;
            }
        }
    }
    private final OutputStream output;
    private final long expectedBytes;
    private final String expectedSha256;
    private final MessageDigest digest;
    private long received;
    private int nextSequence;
    private boolean closed, verified;

    static boolean allowedMessage(String expectedOrigin, String currentUrl, String sourceOrigin, boolean mainFrame) {
        if (!mainFrame) return false;
        try {
            URI expected=new URI(expectedOrigin), current=new URI(currentUrl), source=new URI(sourceOrigin);
            if (source.getRawQuery()!=null || source.getRawFragment()!=null ||
                    !(source.getRawPath()==null || source.getRawPath().isEmpty() || source.getRawPath().equals("/"))) return false;
            String key=secureOrigin(expectedOrigin,expected);
            return !key.isEmpty() && key.equals(secureOrigin(currentUrl,current)) && key.equals(secureOrigin(sourceOrigin,source));
        } catch (Exception invalid) { return false; }
    }
    private static String secureOrigin(String raw, URI value) {
        if (raw==null || raw.indexOf('\\')>=0 || !"https".equals(value.getScheme()) ||
                value.getHost()==null || value.getRawUserInfo()!=null) return "";
        for (int i=0;i<raw.length();i++) if (raw.charAt(i)<=32 || raw.charAt(i)==127) return "";
        int port=value.getPort()==-1?443:value.getPort();
        if (port<1 || port>65535) return "";
        return "https://" + value.getHost().toLowerCase(Locale.ROOT) + ":" + port;
    }

    static void validateMetadata(String fileName, String mimeType, long totalBytes, String sha256) {
        if (fileName == null || fileName.isEmpty() || !fileName.equals(fileName.trim()) ||
                fileName.codePointCount(0, fileName.length()) > 180 || fileName.matches("[. ]+") ||
                mimeType == null || mimeType.length() > 180 ||
                !mimeType.matches("[a-zA-Z0-9.+_-]+/[a-zA-Z0-9.+_-]+") ||
                totalBytes < 0 || totalBytes > MAX_BYTES ||
                sha256 == null || !sha256.matches("[a-f0-9]{64}")) {
            throw new IllegalArgumentException("Invalid download metadata.");
        }
        for (int i = 0; i < fileName.length(); i++) {
            char c = fileName.charAt(i);
            if (c < 32 || c == 127 || "\\/<>:\"|?*".indexOf(c) >= 0)
                throw new IllegalArgumentException("Invalid download filename.");
            if (Character.isHighSurrogate(c)) {
                if (i + 1 >= fileName.length() || !Character.isLowSurrogate(fileName.charAt(++i)))
                    throw new IllegalArgumentException("Invalid download filename.");
            } else if (Character.isLowSurrogate(c)) {
                throw new IllegalArgumentException("Invalid download filename.");
            }
        }
    }

    SupportDownloadTransfer(OutputStream output, long totalBytes, String sha256) {
        if (output == null || totalBytes < 0 || totalBytes > MAX_BYTES ||
                sha256 == null || !sha256.matches("[a-f0-9]{64}"))
            throw new IllegalArgumentException("Invalid download transfer.");
        this.output = output;
        this.expectedBytes = totalBytes;
        this.expectedSha256 = sha256;
        try { this.digest = MessageDigest.getInstance("SHA-256"); }
        catch (NoSuchAlgorithmException impossible) { throw new IllegalStateException("SHA-256 unavailable.", impossible); }
    }

    synchronized void append(int sequence, byte[] bytes) throws IOException {
        if (closed || verified || sequence != nextSequence || bytes == null ||
                bytes.length == 0 || bytes.length > MAX_CHUNK_BYTES ||
                received + bytes.length > expectedBytes) {
            throw new IOException("Download chunks do not match the approved transfer.");
        }
        output.write(bytes);
        digest.update(bytes);
        received += bytes.length;
        nextSequence++;
    }

    synchronized void finish(int sequence) throws IOException {
        if (closed || verified || sequence != nextSequence || received != expectedBytes)
            throw new IOException("Download is incomplete.");
        StringBuilder actual = new StringBuilder(64);
        for (byte value : digest.digest()) actual.append(String.format(Locale.ROOT, "%02x", value & 255));
        if (!actual.toString().equals(expectedSha256)) throw new IOException("Download checksum did not match.");
        output.flush();
        output.close();
        closed = true;
        verified = true;
    }

    synchronized boolean verified() { return verified; }
    synchronized long receivedBytes() { return received; }
    synchronized int nextSequence() { return nextSequence; }

    @Override public synchronized void close() throws IOException {
        if (!closed) {
            closed = true;
            output.close();
        }
    }
}
