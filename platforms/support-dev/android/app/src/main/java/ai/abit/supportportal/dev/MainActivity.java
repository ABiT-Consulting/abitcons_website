package ai.abit.supportportal.dev;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.MotionEvent;
import android.webkit.CookieManager;
import android.webkit.PermissionRequest;
import android.webkit.SslErrorHandler;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.net.http.SslError;
import android.widget.TextView;
import android.widget.Toast;
import java.util.ArrayList;

public final class MainActivity extends Activity {
    private static final int MICROPHONE_REQUEST=7201, FILE_REQUEST=7202;
    private WebView browser;
    private DevConfiguration configuration;
    private SupportDownloadBridge downloads;
    private PermissionRequest pendingMicrophone;
    private ValueCallback<Uri[]> pendingFiles;
    private long lastInteraction=0;

    private boolean recentInteraction() { return lastInteraction>0 && SystemClock.elapsedRealtime()-lastInteraction<15000; }
    private boolean trusted() { return browser!=null && configuration!=null && configuration.trusted(browser.getUrl()); }
    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        try { configuration=DevConfiguration.load(this); }
        catch (Exception ignored) {
            TextView error=new TextView(this);
            error.setText("Support connection required. Install a build configured for its reviewed Support environment.");
            error.setPadding(36,72,36,36); setContentView(error); return;
        }
        browser=new WebView(this);
        setContentView(browser);
        WebSettings settings=browser.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setUserAgentString(settings.getUserAgentString()+" ABiTSupportAndroid/1");
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setSupportMultipleWindows(false);
        settings.setMediaPlaybackRequiresUserGesture(true);
        settings.setSafeBrowsingEnabled(true);
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(browser,false);
        browser.setOnTouchListener((view,event)->{
            if (event.getAction()==MotionEvent.ACTION_UP) lastInteraction=SystemClock.elapsedRealtime();
            return false;
        });
        browser.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view,WebResourceRequest request) {
                String url=request.getUrl().toString();
                if (configuration.trusted(url)) return false;
                if (request.isForMainFrame() && request.hasGesture() && configuration.external(url)) confirmExternal(url);
                return true;
            }
            @Override public void onPageStarted(WebView view,String url,android.graphics.Bitmap icon) {
                cancelMicrophone();
                if (downloads!=null) downloads.onNavigation();
                if (!configuration.trusted(url)) view.stopLoading();
            }
            @Override public void onReceivedSslError(WebView view,SslErrorHandler handler,SslError error) {
                handler.cancel(); Toast.makeText(MainActivity.this,"Secure connection could not be verified.",Toast.LENGTH_LONG).show();
            }
        });
        browser.setWebChromeClient(new WebChromeClient() {
            @Override public void onPermissionRequest(PermissionRequest request) {
                runOnUiThread(()->{
                    String[] resources=request.getResources();
                    if (!trusted() || !recentInteraction() || !configuration.trusted(request.getOrigin().toString()) ||
                        resources.length!=1 || !PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resources[0])) {
                        request.deny(); return;
                    }
                    cancelMicrophone();
                    pendingMicrophone=request;
                    if (checkSelfPermission(Manifest.permission.RECORD_AUDIO)==PackageManager.PERMISSION_GRANTED) {
                        request.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE}); pendingMicrophone=null;
                    } else requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO},MICROPHONE_REQUEST);
                });
            }
            @Override public void onPermissionRequestCanceled(PermissionRequest request) {
                if (pendingMicrophone==request) pendingMicrophone=null;
            }
            @Override public boolean onShowFileChooser(WebView view,ValueCallback<Uri[]> callback,FileChooserParams params) {
                if (!trusted() || !recentInteraction()) { callback.onReceiveValue(null); return true; }
                if (pendingFiles!=null) pendingFiles.onReceiveValue(null);
                pendingFiles=callback;
                Intent chooser=new Intent(Intent.ACTION_OPEN_DOCUMENT);
                chooser.addCategory(Intent.CATEGORY_OPENABLE); chooser.setType("*/*");
                chooser.putExtra(Intent.EXTRA_ALLOW_MULTIPLE,params.getMode()==FileChooserParams.MODE_OPEN_MULTIPLE);
                try { startActivityForResult(chooser,FILE_REQUEST); }
                catch (Exception ignored) { pendingFiles.onReceiveValue(null); pendingFiles=null; }
                return true;
            }
        });
        try { downloads=new SupportDownloadBridge(this,browser,configuration); }
        catch (RuntimeException unavailable) { downloads=null; }
        browser.setDownloadListener((url,userAgent,contentDisposition,mimeType,length)->{
            if (url!=null && url.startsWith("blob:")) {
                if (downloads!=null) downloads.unhandledDownload();
                else Toast.makeText(this,"Update Android System WebView to save Support files.",Toast.LENGTH_LONG).show();
                return;
            }
            if (trusted() && recentInteraction() && configuration.trusted(url)) {
                new AlertDialog.Builder(this).setTitle("Save attachment")
                    .setMessage("Open this Support attachment in your browser? Your browser may require sign-in.")
                    .setNegativeButton("Cancel",null).setPositiveButton("Open browser",(dialog,which)->openBrowser(url)).show();
            }
        });
        // The main-frame, exact-origin save bridge accepts bounded bytes only; no URLs, tokens or arbitrary paths.
        browser.loadUrl(configuration.startUrl);
    }
    private void openBrowser(String url) {
        if (!configuration.trusted(url) && !configuration.external(url)) return;
        try { startActivity(new Intent(Intent.ACTION_VIEW,Uri.parse(url))); }
        catch (Exception ignored) { Toast.makeText(this,"Browser unavailable.",Toast.LENGTH_SHORT).show(); }
    }
    private void confirmExternal(String url) {
        if (!recentInteraction() || !configuration.external(url)) return;
        new AlertDialog.Builder(this).setTitle("Open external site").setMessage("Open this approved site in your browser?")
            .setNegativeButton("Cancel",null).setPositiveButton("Open browser",(dialog,which)->openBrowser(url)).show();
    }
    private void cancelMicrophone() { if (pendingMicrophone!=null) { pendingMicrophone.deny(); pendingMicrophone=null; } }
    @Override public void onRequestPermissionsResult(int request,String[] permissions,int[] grants) {
        super.onRequestPermissionsResult(request,permissions,grants);
        if (request==MICROPHONE_REQUEST && pendingMicrophone!=null) {
            if (trusted() && grants.length>0 && grants[0]==PackageManager.PERMISSION_GRANTED &&
                configuration.trusted(pendingMicrophone.getOrigin().toString()))
                pendingMicrophone.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
            else pendingMicrophone.deny();
            pendingMicrophone=null;
        }
    }
    @Override protected void onActivityResult(int request,int result,Intent data) {
        super.onActivityResult(request,result,data);
        if (downloads!=null && downloads.onActivityResult(request,result,data)) return;
        if (request!=FILE_REQUEST || pendingFiles==null) return;
        ArrayList<Uri> chosen=new ArrayList<>();
        if (result==RESULT_OK && trusted() && data!=null) {
            if (data.getClipData()!=null) {
                for (int i=0;i<Math.min(5,data.getClipData().getItemCount());i++) {
                    Uri uri=data.getClipData().getItemAt(i).getUri();
                    if ("content".equals(uri.getScheme())) chosen.add(uri);
                }
            } else if (data.getData()!=null && "content".equals(data.getData().getScheme())) chosen.add(data.getData());
        }
        pendingFiles.onReceiveValue(chosen.isEmpty()?null:chosen.toArray(new Uri[0])); pendingFiles=null;
    }
    @Override public void onBackPressed() {
        if (browser!=null && browser.canGoBack()) browser.goBack(); else super.onBackPressed();
    }
    @Override protected void onPause() { cancelMicrophone(); if (browser!=null) browser.onPause(); super.onPause(); }
    @Override protected void onResume() {
        super.onResume();
        if (browser!=null) {
            browser.onResume();
            if (trusted()) browser.evaluateJavascript("window.dispatchEvent(new Event('focus'));",null);
        }
    }
    @Override protected void onDestroy() {
        cancelMicrophone();
        if (pendingFiles!=null) { pendingFiles.onReceiveValue(null); pendingFiles=null; }
        if (downloads!=null) downloads.close();
        if (browser!=null) { browser.stopLoading(); browser.destroy(); browser=null; }
        super.onDestroy();
    }
}
