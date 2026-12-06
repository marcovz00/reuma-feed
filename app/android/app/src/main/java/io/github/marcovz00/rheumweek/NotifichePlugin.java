package io.github.marcovz00.rheumweek;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.app.NotificationManagerCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

/**
 * Notifiche dell'app Android, senza Firebase: l'interfaccia (index.html) accende gli avvisi presso il
 * servizio NewsRheum e poi chiama attiva({url}); da lì l'app chiede da sola, ogni ora circa e solo con la
 * rete, se ci sono notifiche nuove (vedi Controllo) e le mostra.
 *
 *   stato()            → { permesso, attive }
 *   chiediPermesso()   → { permesso }   (da Android 13 compare la richiesta di sistema)
 *   attiva({ url })    → controlli periodici, più uno subito
 *   disattiva()        → niente più controlli
 *   apriImpostazioni() → impostazioni delle notifiche di NewsRheum
 */
@CapacitorPlugin(
    name = "Notifiche",
    permissions = { @Permission(strings = { Manifest.permission.POST_NOTIFICATIONS }, alias = "notifiche") }
)
public class NotifichePlugin extends Plugin {

    private boolean permesso() {
        return NotificationManagerCompat.from(getContext()).areNotificationsEnabled();
    }

    private void rispondi(PluginCall call) {
        JSObject r = new JSObject();
        r.put("permesso", permesso());
        r.put("attive", Controllo.attive(getContext()));
        call.resolve(r);
    }

    @PluginMethod
    public void stato(PluginCall call) {
        rispondi(call);
    }

    @PluginMethod
    public void chiediPermesso(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && getPermissionState("notifiche") != PermissionState.GRANTED) {
            requestPermissionForAlias("notifiche", call, "dopoPermesso");
        } else {
            rispondi(call);
        }
    }

    @PermissionCallback
    private void dopoPermesso(PluginCall call) {
        rispondi(call);
    }

    @PluginMethod
    public void attiva(PluginCall call) {
        String url = call.getString("url");
        if (url == null || !url.startsWith("https://")) {
            call.reject("Indirizzo non valido");
            return;
        }
        Context c = getContext().getApplicationContext();
        if (!Controllo.attiva(c, url)) {
            call.reject("Controlli in background non disponibili");
            return;
        }
        // la conferma «Notifiche attive» arriva subito, senza aspettare il primo controllo periodico
        new Thread(() -> Controllo.controlla(c)).start();
        rispondi(call);
    }

    @PluginMethod
    public void disattiva(PluginCall call) {
        Controllo.disattiva(getContext());
        rispondi(call);
    }

    @PluginMethod
    public void apriImpostazioni(PluginCall call) {
        Intent i;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            i = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, getContext().getPackageName());
        } else {
            i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getContext().getPackageName()));
        }
        try {
            getActivity().startActivity(i);
            call.resolve();
        } catch (Exception e) {
            call.reject("Impostazioni non disponibili");
        }
    }
}
