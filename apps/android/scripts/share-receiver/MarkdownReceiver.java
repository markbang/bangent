package dev.bangent.qa.markdown;

import android.app.Activity;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;
import android.os.ParcelFileDescriptor;
import android.os.Process;
import android.util.Log;
import android.view.Gravity;
import android.widget.TextView;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import org.json.JSONArray;
import org.json.JSONObject;

public final class MarkdownReceiver extends Activity {
    private static final String TAG = "BangentMarkdownQa";
    private static final String[] MARKERS = {"QA-FIRST-雪", "QA-MIDDLE-Δ", "QA-TAIL-✓"};

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        Log.i(TAG, "started");
        TextView result = new TextView(this);
        result.setGravity(Gravity.CENTER);
        result.setPadding(32, 64, 32, 64);
        result.setText("Reading QA share");
        setContentView(result);
        Intent delivery = getIntent();
        new Thread(() -> {
            try {
                JSONObject report = inspect(delivery);
                Log.i(TAG, report.toString());
                runOnUiThread(() -> result.setText("Bangent QA Receiver\n\nSHA-256\n" + report.optString("sha256")));
            } catch (Exception failure) {
                Log.i(TAG, "receive-error: " + failure.getClass().getSimpleName());
                runOnUiThread(() -> result.setText("QA receive failed"));
            }
        }).start();
    }

    private JSONObject inspect(Intent delivery) throws Exception {
        Uri stream = delivery.getParcelableExtra(Intent.EXTRA_STREAM, Uri.class);
        if (stream == null || !"content".equals(stream.getScheme()) || !"dev.bangent.app.markdown".equals(stream.getAuthority())) {
            throw new IllegalArgumentException("Unexpected share URI");
        }
        int uid = Process.myUid();
        int pid = Process.myPid();
        boolean readGrant = checkUriPermission(stream, pid, uid, Intent.FLAG_GRANT_READ_URI_PERMISSION) == PackageManager.PERMISSION_GRANTED;
        boolean writeGrant = checkUriPermission(stream, pid, uid, Intent.FLAG_GRANT_WRITE_URI_PERMISSION) == PackageManager.PERMISSION_GRANTED;
        ClipData clip = delivery.getClipData();
        byte[] body;
        try (InputStream input = getContentResolver().openInputStream(stream)) {
            if (input == null) throw new IllegalStateException("No content stream");
            ByteArrayOutputStream collected = new ByteArrayOutputStream();
            byte[] buffer = new byte[8192];
            for (int count; (count = input.read(buffer)) != -1; ) {
                if (collected.size() + count > 8 * 1024 * 1024) throw new IllegalStateException("QA read limit exceeded");
                collected.write(buffer, 0, count);
            }
            body = collected.toByteArray();
        }
        boolean writeDenied = false;
        // Probe the actual provider without modifying the file even if a write grant regresses.
        try (ParcelFileDescriptor ignored = getContentResolver().openFileDescriptor(stream, "rw")) {
        } catch (SecurityException expected) {
            writeDenied = true;
        }
        String text = new String(body, StandardCharsets.UTF_8);
        JSONArray offsets = new JSONArray();
        for (String marker : MARKERS) offsets.put(text.indexOf(marker) == text.lastIndexOf(marker) ? text.indexOf(marker) : -1);
        StringBuilder hash = new StringBuilder(64);
        for (byte octet : MessageDigest.getInstance("SHA-256").digest(body)) {
            hash.append(Character.forDigit((octet >> 4) & 15, 16)).append(Character.forDigit(octet & 15, 16));
        }
        return new JSONObject()
                .put("uid", uid)
                .put("send", Intent.ACTION_SEND.equals(delivery.getAction()))
                .put("markdown", "text/markdown".equals(delivery.getType()))
                .put("name", "reading-alpha.md".equals(stream.getLastPathSegment()))
                .put("clipMatchesStream", clip != null && clip.getItemCount() == 1 && stream.equals(clip.getItemAt(0).getUri()))
                .put("extraText", delivery.hasExtra(Intent.EXTRA_TEXT))
                .put("readGrant", readGrant)
                .put("writeGrant", writeGrant)
                .put("writeDenied", writeDenied)
                .put("bytes", body.length)
                .put("sha256", hash.toString())
                .put("markerOffsets", offsets)
                .put("redactions", text.contains("QA_API_KEY=[redacted]\nFixture URL: [redacted-url]\nFixture path: [redacted-path]"));
    }
}
