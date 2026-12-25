package io.github.marcovz00.rheumweek;

import android.content.res.Configuration;
import android.os.Build;
import android.os.Bundle;
import androidx.core.content.ContextCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(NotifichePlugin.class); // notifiche (Highlights del lunedì, autori seguiti)
        registerPlugin(AbbonamentoPlugin.class); // abbonamento con Google Play
        super.onCreate(savedInstanceState);
        paintBackground();
        paintBars();
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        paintBackground();
        paintBars();
        // Passaggio chiaro/scuro con l'app aperta: icone della barra di stato e di navigazione
        // scure sul fondo chiaro, chiare sul fondo scuro
        boolean night = (newConfig.uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        WindowInsetsControllerCompat bars = WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        bars.setAppearanceLightStatusBars(!night);
        bars.setAppearanceLightNavigationBars(!night);
    }

    // Fino ad Android 14 le barre di sistema hanno un colore loro: le dipinge come il fondo dell'app
    // (bianco o blu notte), così sopra c'è la barra di stato chiara e sotto la barra dei tasti uguale.
    // Da Android 15 l'app va da bordo a bordo e queste chiamate non servono.
    @SuppressWarnings("deprecation")
    private void paintBars() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.VANILLA_ICE_CREAM) return;
        int bg = ContextCompat.getColor(this, R.color.app_background);
        getWindow().setStatusBarColor(bg);
        // icone scure nella barra dei tasti solo da Android 8; prima resta quella nera di sistema
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) getWindow().setNavigationBarColor(bg);
    }

    // Fondo della WebView uguale a quello dell'app (bianco o blu notte), senza lampi all'apertura
    private void paintBackground() {
        if (getBridge() != null && getBridge().getWebView() != null) {
            getBridge().getWebView().setBackgroundColor(ContextCompat.getColor(this, R.color.app_background));
        }
    }
}
