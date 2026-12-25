package io.github.marcovz00.rheumweek;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.util.Log;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Controllo periodico delle notifiche (JobScheduler, circa ogni ora, solo con la rete; riparte da solo
 * dopo il riavvio del telefono). Chiede al servizio NewsRheum le notifiche in coda per questo dispositivo
 * (GET …/api/notify/pending?id=…) e le mostra: i nuovi Highlights del lunedì e gli articoli nuovi
 * degli autori seguiti. Toccando la notifica l'app si apre sulla sezione giusta (rheumweek://apri?tab=…).
 */
public class Controllo extends JobService {

    private static final String TAG = "RW] Notifiche";
    private static final int JOB = 7207;
    private static final String PREFS = "notifiche";
    private static final String CANALE_HL = "highlights";
    private static final String CANALE_AU = "autori";

    // ---------- pianificazione ----------

    static boolean attive(Context c) {
        return prefs(c).getString("url", null) != null;
    }

    /** Pianifica i controlli; false se il sistema li rifiuta. */
    static boolean attiva(Context c, String url) {
        canali(c);
        JobScheduler js = (JobScheduler) c.getSystemService(Context.JOB_SCHEDULER_SERVICE);
        // già pianificato con lo stesso indirizzo: non si riparte da capo con l'attesa
        if (url.equals(prefs(c).getString("url", null)) && js.getPendingJob(JOB) != null) return true;
        JobInfo job = new JobInfo.Builder(JOB, new ComponentName(c, Controllo.class))
            .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
            .setPeriodic(TimeUnit.HOURS.toMillis(1), TimeUnit.MINUTES.toMillis(20))
            .setPersisted(true)
            .build();
        try {
            if (js.schedule(job) != JobScheduler.RESULT_SUCCESS) return false;
        } catch (RuntimeException e) {
            Log.w(TAG, "pianificazione non riuscita: " + e);
            return false;
        }
        prefs(c).edit().putString("url", url).apply();
        return true;
    }

    static void disattiva(Context c) {
        prefs(c).edit().remove("url").apply();
        ((JobScheduler) c.getSystemService(Context.JOB_SCHEDULER_SERVICE)).cancel(JOB);
    }

    private static SharedPreferences prefs(Context c) {
        return c.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    // le categorie nelle impostazioni di Android: con gli stessi codici, i nomi nuovi sostituiscono quelli vecchi
    private static void canali(Context c) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        NotificationChannel hl = new NotificationChannel(CANALE_HL, "Highlights", NotificationManager.IMPORTANCE_DEFAULT);
        hl.setDescription("The new Highlights, every Monday");
        NotificationChannel au = new NotificationChannel(CANALE_AU, "Followed authors", NotificationManager.IMPORTANCE_DEFAULT);
        au.setDescription("New articles by the authors you follow");
        nm.createNotificationChannel(hl);
        nm.createNotificationChannel(au);
    }

    // ---------- il lavoro in background ----------

    @Override
    public boolean onStartJob(JobParameters p) {
        new Thread(() -> {
            controlla(getApplicationContext());
            jobFinished(p, false); // se qualcosa va storto si riprova al prossimo giro
        }).start();
        return true;
    }

    @Override
    public boolean onStopJob(JobParameters p) {
        return true;
    }

    /** Scarica le notifiche in coda e le mostra. Gira fuori dal thread principale. */
    static synchronized void controlla(Context c) {
        String url = prefs(c).getString("url", null);
        if (url == null) return;
        HttpURLConnection con = null;
        try {
            con = (HttpURLConnection) new URL(url).openConnection();
            con.setConnectTimeout(15000);
            con.setReadTimeout(20000);
            con.setRequestProperty("Accept", "application/json");
            con.setUseCaches(false);
            int code = con.getResponseCode();
            if (code != 200) {
                Log.w(TAG, "risposta " + code);
                return;
            }
            JSONObject r = new JSONObject(leggi(con.getInputStream()));
            if (r.optBoolean("gone")) { // il servizio non conosce più questo dispositivo: niente più controlli
                disattiva(c);
                Log.i(TAG, "iscrizione non più valida, controlli fermati");
                return;
            }
            JSONArray items = r.optJSONArray("items");
            if (items == null || items.length() == 0) return;
            canali(c);
            for (int i = 0; i < items.length(); i++) mostra(c, items.getJSONObject(i));
            Log.i(TAG, items.length() + " notifiche");
        } catch (Exception e) {
            Log.w(TAG, "controllo non riuscito: " + e);
        } finally {
            if (con != null) con.disconnect();
        }
    }

    private static void mostra(Context c, JSONObject n) {
        NotificationManagerCompat nm = NotificationManagerCompat.from(c);
        if (!nm.areNotificationsEnabled()) return;
        String title = n.optString("title", "NewsRheum");
        String body = n.optString("body", "");
        String tag = n.optString("tag", "newsrheum");
        String link = n.optString("link", "feed");
        if (!link.matches("week|feed|authors|saved")) link = "feed";
        // tocco sulla notifica: l'app si apre sulla sezione giusta (n: ogni tocco si conta una volta sola)
        Intent open = new Intent(Intent.ACTION_VIEW, Uri.parse("rheumweek://apri?tab=" + link + "&n=" + System.currentTimeMillis()))
            .setClass(c, MainActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent pi = PendingIntent.getActivity(c, tag.hashCode(), open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        NotificationCompat.Builder b = new NotificationCompat.Builder(c, link.equals("authors") ? CANALE_AU : CANALE_HL)
            .setSmallIcon(R.drawable.ic_stat_newsrheum)
            .setColor(ContextCompat.getColor(c, R.color.notifica))
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
            .setContentIntent(pi)
            .setAutoCancel(true)
            .setPriority(NotificationCompat.PRIORITY_DEFAULT);
        try {
            nm.notify(tag, 1, b.build()); // stessa etichetta: la notifica nuova prende il posto della vecchia
        } catch (SecurityException e) {
            Log.w(TAG, "permesso mancante");
        }
    }

    private static String leggi(InputStream in) throws java.io.IOException {
        try (InputStream s = in; ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buf = new byte[8192];
            int n;
            while ((n = s.read(buf)) > 0) {
                out.write(buf, 0, n);
                if (out.size() > 512 * 1024) throw new java.io.IOException("risposta troppo grande");
            }
            return out.toString(StandardCharsets.UTF_8.name());
        }
    }
}
