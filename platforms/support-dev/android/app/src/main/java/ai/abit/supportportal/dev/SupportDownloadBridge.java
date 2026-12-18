package ai.abit.supportportal.dev;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.provider.DocumentsContract;
import android.util.Base64;
import android.webkit.WebView;
import android.widget.Toast;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebMessageCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import java.io.OutputStream;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONObject;

/** Exact-origin, main-frame byte saving through the user's system document picker. */
final class SupportDownloadBridge implements AutoCloseable {
    static final int SAVE_REQUEST = 7203;
    private static final int PROTOCOL = 1;
    private static final long IDLE_TIMEOUT_MS = 180_000;
    private final Activity activity;
    private final WebView browser;
    private final DevConfiguration configuration;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final AtomicBoolean fallbackCleanupStarted = new AtomicBoolean();
    private Pending pending;
    private boolean pickerOpen, closed, installed;
    private final Runnable expiry = () -> cancelPending("error", "The save request expired. Choose Download again.");

    private static final class Pending {
        final String id, fileName, mimeType, sha256;
        final long totalBytes;
        final JavaScriptReplyProxy reply;
        volatile boolean cancelled, verified;
        boolean busy;
        Uri uri;
        SupportDownloadTransfer transfer;
        Pending(String id, String fileName, String mimeType, long totalBytes, String sha256, JavaScriptReplyProxy reply) {
            this.id=id; this.fileName=fileName; this.mimeType=mimeType;
            this.totalBytes=totalBytes; this.sha256=sha256; this.reply=reply;
        }
    }

    SupportDownloadBridge(Activity activity, WebView browser, DevConfiguration configuration) {
        this.activity=activity; this.browser=browser; this.configuration=configuration;
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(browser, "abitSupportDownloads",
                Collections.singleton(configuration.origin.toString()), this::receive);
            installed=true;
        }
    }

    private boolean trusted() { return !closed && configuration.trusted(browser.getUrl()); }
    private static boolean validId(String id) {
        return id != null && id.matches("[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}");
    }
    private static void fields(JSONObject value, String... names) {
        Set<String> allowed = new HashSet<>(Arrays.asList(names));
        for (java.util.Iterator<String> iterator=value.keys(); iterator.hasNext();)
            if (!allowed.contains(iterator.next())) throw new IllegalArgumentException("Unexpected save field.");
    }
    private static long integer(JSONObject value, String name) throws Exception {
        Object raw=value.get(name);
        if (!(raw instanceof Number)) throw new IllegalArgumentException("Invalid save number.");
        long result=((Number)raw).longValue();
        if (((Number)raw).doubleValue() != (double)result) throw new IllegalArgumentException("Invalid save number.");
        return result;
    }
    private static String text(JSONObject value, String name) throws Exception {
        Object raw=value.get(name);
        if (!(raw instanceof String)) throw new IllegalArgumentException("Invalid save text.");
        return (String)raw;
    }
    private void send(JavaScriptReplyProxy reply, String id, String type, JSONObject details) {
        if (closed) return;
        try {
            JSONObject value=details == null ? new JSONObject() : details;
            value.put("version",PROTOCOL); value.put("id",id); value.put("type",type);
            reply.postMessage(value.toString());
        } catch (Exception ignored) { /* A detached page cannot receive a completion. */ }
    }
    private void error(JavaScriptReplyProxy reply, String id, String message) {
        try { send(reply,id,"error",new JSONObject().put("message",message)); }
        catch (Exception ignored) { }
    }
    private void renew() { main.removeCallbacks(expiry); main.postDelayed(expiry,IDLE_TIMEOUT_MS); }

    private void receive(WebView view, WebMessageCompat message, Uri sourceOrigin,
            boolean isMainFrame, JavaScriptReplyProxy reply) {
        if (view != browser || !trusted() || !SupportDownloadTransfer.allowedMessage(
                configuration.origin.toString(),browser.getUrl(),sourceOrigin.toString(),isMainFrame)) return;
        String id=null;
        try {
            if (message.getType() != WebMessageCompat.TYPE_STRING) return;
            String raw=message.getData();
            if (raw == null || raw.length() > 70_000) return;
            JSONObject value=new JSONObject(raw);
            id=text(value,"id");
            if (!validId(id)) return;
            if (integer(value,"version") != PROTOCOL) throw new IllegalArgumentException("Save protocol mismatch.");
            String type=text(value,"type");
            if ("begin".equals(type)) {
                fields(value,"version","id","type","fileName","mimeType","totalBytes","sha256");
                if (pending != null || pickerOpen) {
                    error(reply,id,"Finish the current save dialog before another download."); return;
                }
                String name=text(value,"fileName"), mime=text(value,"mimeType"), sha=text(value,"sha256");
                long total=integer(value,"totalBytes");
                SupportDownloadTransfer.validateMetadata(name,mime,total,sha);
                Pending next=new Pending(id,name,mime,total,sha,reply);
                pending=next; pickerOpen=true; renew();
                Intent chooser=new Intent(Intent.ACTION_CREATE_DOCUMENT);
                chooser.addCategory(Intent.CATEGORY_OPENABLE);
                chooser.setType(mime); chooser.putExtra(Intent.EXTRA_TITLE,name);
                chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
                try { activity.startActivityForResult(chooser,SAVE_REQUEST); }
                catch (Exception unavailable) {
                    pickerOpen=false; pending=null; main.removeCallbacks(expiry);
                    error(reply,id,"The system save dialog is unavailable.");
                }
                return;
            }
            Pending current=pending;
            if (current == null || !current.id.equals(id)) {
                error(reply,id,"This save request is no longer active."); return;
            }
            if ("cancel".equals(type)) {
                fields(value,"version","id","type");
                cancelPending("canceled",null); return;
            }
            if (current.busy || current.transfer == null || current.cancelled)
                throw new IllegalArgumentException("Save transfer is not ready.");
            long sequence=integer(value,"sequence");
            if (sequence < 0 || sequence > Integer.MAX_VALUE)
                throw new IllegalArgumentException("Invalid save sequence.");
            if ("chunk".equals(type)) {
                fields(value,"version","id","type","sequence","base64");
                String encoded=text(value,"base64");
                if (encoded.isEmpty() || encoded.length() > 4*((SupportDownloadTransfer.MAX_CHUNK_BYTES+2)/3) ||
                        encoded.length()%4 != 0 || !encoded.matches("[A-Za-z0-9+/]*={0,2}"))
                    throw new IllegalArgumentException("Invalid save bytes.");
                byte[] bytes=Base64.decode(encoded,Base64.NO_WRAP);
                if (!Base64.encodeToString(bytes,Base64.NO_WRAP).equals(encoded))
                    throw new IllegalArgumentException("Noncanonical save bytes.");
                current.busy=true; renew();
                worker.execute(() -> {
                    try {
                        if (current.cancelled) return;
                        current.transfer.append((int)sequence,bytes);
                        main.post(() -> {
                            if (pending != current || current.cancelled || !trusted()) return;
                            current.busy=false; renew();
                            try { send(current.reply,current.id,"ack",new JSONObject().put("sequence",sequence)); }
                            catch (Exception ignored) { fail(current); }
                        });
                    } catch (Exception failure) { main.post(() -> fail(current)); }
                });
                return;
            }
            if ("finish".equals(type)) {
                fields(value,"version","id","type","sequence");
                current.busy=true; renew();
                worker.execute(() -> {
                    try {
                        if (current.cancelled) return;
                        current.transfer.finish((int)sequence);
                        current.verified=true;
                        main.post(() -> {
                            if (pending != current || current.cancelled || !trusted()) return;
                            pending=null; main.removeCallbacks(expiry);
                            sendSaved(current);
                        });
                    } catch (Exception failure) { main.post(() -> fail(current)); }
                });
                return;
            }
            throw new IllegalArgumentException("Unknown save action.");
        } catch (Exception failure) {
            if (validId(id)) {
                if (pending != null && pending.id.equals(id)) cancelPending("error","The save request could not be verified.");
                else error(reply,id,"The save request could not be verified.");
            }
        }
    }

    boolean onActivityResult(int request, int result, Intent data) {
        if (request != SAVE_REQUEST) return false;
        pickerOpen=false;
        Pending current=pending;
        Uri selected=data == null ? null : data.getData();
        if (result != Activity.RESULT_OK || selected == null) {
            if (current != null) cancelPending("canceled",null);
            return true;
        }
        if (!"content".equals(selected.getScheme())) {
            if (current != null) cancelPending("error","Choose a document location in the system save dialog.");
            return true;
        }
        if (current == null || current.cancelled || !trusted()) {
            // A closed/cancelled picker still owns this URI; never attach it to a new request.
            queueCleanup(() -> { if (!delete(selected)) main.post(this::cleanupNotice); });
            if (current != null) cancelPending("canceled",null);
            return true;
        }
        current.uri=selected; current.busy=true; renew();
        worker.execute(() -> {
            OutputStream stream=null;
            try {
                if (current.cancelled) { delete(selected); return; }
                stream=activity.getContentResolver().openOutputStream(selected,"wt");
                if (stream == null) throw new IllegalStateException("Document stream unavailable.");
                current.transfer=new SupportDownloadTransfer(stream,current.totalBytes,current.sha256);
                stream=null;
                if (current.cancelled) { cleanup(current); return; }
                main.post(() -> {
                    if (pending != current || current.cancelled || !trusted()) return;
                    current.busy=false; renew();
                    try { send(current.reply,current.id,"ready",new JSONObject().put("maxChunkBytes",SupportDownloadTransfer.MAX_CHUNK_BYTES)); }
                    catch (Exception ignored) { fail(current); }
                });
            } catch (Exception failure) {
                if (stream != null) try { stream.close(); } catch (Exception ignored) { }
                main.post(() -> fail(current));
            }
        });
        return true;
    }

    private void sendSaved(Pending current) {
        try { send(current.reply,current.id,"saved",new JSONObject()
            .put("fileName",current.fileName).put("bytes",current.totalBytes).put("sha256",current.sha256)); }
        catch (Exception ignored) { }
    }
    private void cleanupNotice() {
        try { Toast.makeText(activity.getApplicationContext(),
            "A canceled download may have left a file in the location you selected. Check that location.",
            Toast.LENGTH_LONG).show(); } catch (RuntimeException ignored) { }
    }
    private void queueCleanup(Runnable cleanup) {
        if (!SupportDownloadTransfer.dispatchCleanup(worker,cleanup,fallbackCleanupStarted)) cleanupNotice();
    }
    private boolean delete(Uri uri) {
        if (uri == null) return true;
        try { return DocumentsContract.deleteDocument(activity.getContentResolver(),uri); }
        catch (Exception ignored) { return false; }
    }
    private boolean cleanup(Pending current) {
        if (current.transfer != null) try { current.transfer.close(); } catch (Exception ignored) { }
        return current.verified || current.uri == null || delete(current.uri);
    }
    private void fail(Pending current) {
        if (pending == current) cancelPending("error","The file could not be saved. Try Download again.");
    }
    private void cancelPending(String type, String message) {
        Pending current=pending;
        if (current == null) return;
        pending=null; current.cancelled=true; main.removeCallbacks(expiry);
        queueCleanup(() -> {
            boolean removed=cleanup(current);
            main.post(() -> {
                // Finish may have verified and closed the file before cancellation reached the worker.
                // That file is preserved and can only be reported as saved, never removed or failed.
                if (current.verified) sendSaved(current);
                else if (!removed) {
                    if (closed) cleanupNotice();
                    else error(current.reply,current.id,"The save failed and a partial file may remain in the selected location.");
                } else if ("error".equals(type)) error(current.reply,current.id,message);
                else send(current.reply,current.id,type,null);
            });
        });
    }
    void onNavigation() { cancelPending("canceled",null); }
    void unhandledDownload() {
        Toast.makeText(activity,installed ? "Use the file's Download button in Support." :
            "Update Android System WebView to save Support files.",Toast.LENGTH_LONG).show();
    }
    @Override public void close() {
        if (closed) return;
        cancelPending("canceled",null);
        closed=true; main.removeCallbacks(expiry);
        if (installed) WebViewCompat.removeWebMessageListener(browser,"abitSupportDownloads");
        worker.shutdown();
    }
}
