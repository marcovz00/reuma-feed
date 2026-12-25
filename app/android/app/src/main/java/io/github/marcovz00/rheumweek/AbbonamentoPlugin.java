package io.github.marcovz00.rheumweek;

import android.content.Intent;
import android.net.Uri;
import com.android.billingclient.api.BillingClient;
import com.android.billingclient.api.BillingClient.BillingResponseCode;
import com.android.billingclient.api.BillingClientStateListener;
import com.android.billingclient.api.BillingFlowParams;
import com.android.billingclient.api.BillingResult;
import com.android.billingclient.api.PendingPurchasesParams;
import com.android.billingclient.api.ProductDetails;
import com.android.billingclient.api.Purchase;
import com.android.billingclient.api.PurchasesUpdatedListener;
import com.android.billingclient.api.QueryProductDetailsParams;
import com.android.billingclient.api.QueryPurchasesParams;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.function.Consumer;

/**
 * Abbonamento a NewsRheum con Google Play. Qui si parla solo con Google Play sul telefono: chi può leggere lo
 * decide il servizio NewsRheum, che riceve il codice dell'acquisto (token) e lo controlla con Google
 * (POST …/api/play, vedi api/src/accesso.js). Conferma lui l'acquisto a Google, quindi qui non serve.
 *
 *   prodotto({ id })          → { prezzo }          il prezzo al mese, scritto da Google nella valuta di chi compra
 *   acquista({ id, account }) → { esito, token }    esito: ok | attesa (pagamento da confermare) | annullato | gia (già abbonato)
 *   acquisti()                → { token: [] }       gli abbonamenti attivi dell'account Google del telefono
 *   apri({ url })                                   pagine del Play Store (gestione dell'abbonamento, scheda dell'app)
 */
@CapacitorPlugin(name = "Abbonamento")
public class AbbonamentoPlugin extends Plugin implements PurchasesUpdatedListener {

    /** Una richiesta che aspetta il collegamento a Google Play. */
    private static class Attesa {

        final PluginCall call;
        final Runnable via;

        Attesa(PluginCall call, Runnable via) {
            this.call = call;
            this.via = via;
        }
    }

    private BillingClient google;
    private boolean collegando = false;
    private final List<Attesa> attese = new ArrayList<>();
    private PluginCall inCorso; // l'acquisto aperto: la risposta arriva in onPurchasesUpdated

    // ---------- collegamento ----------

    /** Si collega a Google Play, se serve, e poi esegue. Più richieste insieme aspettano lo stesso collegamento. */
    private void collega(PluginCall call, Runnable via) {
        synchronized (attese) {
            if (google == null) {
                google = BillingClient.newBuilder(getContext())
                    .setListener(this)
                    .enablePendingPurchases(PendingPurchasesParams.newBuilder().enableOneTimeProducts().build())
                    .enableAutoServiceReconnection()
                    .build();
            }
            if (!google.isReady()) {
                attese.add(new Attesa(call, via));
                if (collegando) return;
                collegando = true;
            }
        }
        if (google.isReady()) {
            via.run();
            return;
        }
        google.startConnection(
            new BillingClientStateListener() {
                @Override
                public void onBillingSetupFinished(BillingResult r) {
                    libera(r);
                }

                @Override
                public void onBillingServiceDisconnected() {
                    libera(BillingResult.newBuilder().setResponseCode(BillingResponseCode.SERVICE_DISCONNECTED).build());
                }
            }
        );
    }

    private void libera(BillingResult r) {
        List<Attesa> chi;
        synchronized (attese) {
            collegando = false;
            chi = new ArrayList<>(attese);
            attese.clear();
        }
        for (Attesa a : chi) {
            if (r.getResponseCode() == BillingResponseCode.OK) a.via.run();
            else errore(a.call, r);
        }
    }

    private static void errore(PluginCall call, BillingResult r) {
        String m;
        switch (r.getResponseCode()) {
            case BillingResponseCode.BILLING_UNAVAILABLE:
                m = "Google Play is not available on this phone: check that you are signed in to the Play Store.";
                break;
            case BillingResponseCode.ITEM_UNAVAILABLE:
                m = "The NewsRheum subscription is not available in your country yet.";
                break;
            case BillingResponseCode.NETWORK_ERROR:
            case BillingResponseCode.SERVICE_UNAVAILABLE:
            case BillingResponseCode.SERVICE_DISCONNECTED:
                m = "Google Play is not responding: check your connection and try again.";
                break;
            default:
                m = "The purchase did not go through: please try again.";
        }
        call.reject(m, r.getResponseCode() + " " + r.getDebugMessage());
    }

    // ---------- prodotto ----------

    private void chiedi(PluginCall call, Consumer<ProductDetails> poi) {
        String id = call.getString("id");
        if (id == null) {
            call.reject("Manca il prodotto");
            return;
        }
        QueryProductDetailsParams.Product p = QueryProductDetailsParams.Product.newBuilder()
            .setProductId(id)
            .setProductType(BillingClient.ProductType.SUBS)
            .build();
        collega(call, () ->
            google.queryProductDetailsAsync(
                QueryProductDetailsParams.newBuilder().setProductList(Collections.singletonList(p)).build(),
                (r, trovati) -> {
                    if (r.getResponseCode() != BillingResponseCode.OK) {
                        errore(call, r);
                        return;
                    }
                    List<ProductDetails> l = trovati.getProductDetailsList();
                    if (l.isEmpty() || offerta(l.get(0)) == null) {
                        call.reject("The NewsRheum subscription is not available on this phone yet.", "assente");
                        return;
                    }
                    poi.accept(l.get(0));
                }
            )
        );
    }

    /** Il piano mensile di base (senza offerte), o la prima offerta che c'è. */
    private static ProductDetails.SubscriptionOfferDetails offerta(ProductDetails p) {
        List<ProductDetails.SubscriptionOfferDetails> l = p.getSubscriptionOfferDetails();
        if (l == null || l.isEmpty()) return null;
        for (ProductDetails.SubscriptionOfferDetails o : l) if (o.getOfferId() == null) return o;
        return l.get(0);
    }

    @PluginMethod
    public void prodotto(PluginCall call) {
        chiedi(call, p -> {
            List<ProductDetails.PricingPhase> fasi = offerta(p).getPricingPhases().getPricingPhaseList();
            JSObject r = new JSObject();
            r.put("prezzo", fasi.get(fasi.size() - 1).getFormattedPrice()); // l'ultima fase è il prezzo pieno
            call.resolve(r);
        });
    }

    // ---------- acquisto ----------

    private static void rispondi(PluginCall call, String esito, String token) {
        JSObject r = new JSObject();
        r.put("esito", esito);
        if (token != null) r.put("token", token);
        call.resolve(r);
    }

    @PluginMethod
    public void acquista(PluginCall call) {
        chiedi(call, p ->
            getActivity().runOnUiThread(() -> {
                if (inCorso != null) rispondi(inCorso, "annullato", null); // un acquisto lasciato a metà
                BillingFlowParams.Builder b = BillingFlowParams.newBuilder().setProductDetailsParamsList(
                    Collections.singletonList(
                        BillingFlowParams.ProductDetailsParams.newBuilder()
                            .setProductDetails(p)
                            .setOfferToken(offerta(p).getOfferToken())
                            .build()
                    )
                );
                String account = call.getString("account"); // un'impronta, non l'email
                if (account != null) b.setObfuscatedAccountId(account);
                inCorso = call;
                BillingResult r = google.launchBillingFlow(getActivity(), b.build());
                if (r.getResponseCode() != BillingResponseCode.OK && inCorso != null) onPurchasesUpdated(r, null);
            })
        );
    }

    @Override
    public void onPurchasesUpdated(BillingResult r, List<Purchase> l) {
        PluginCall call = inCorso;
        inCorso = null;
        if (call == null) return; // acquisto finito fuori dall'app: lo trova acquisti()
        int c = r.getResponseCode();
        if (c == BillingResponseCode.OK && l != null) {
            for (Purchase p : l) {
                if (p.getPurchaseState() == Purchase.PurchaseState.PURCHASED) {
                    rispondi(call, "ok", p.getPurchaseToken());
                    return;
                }
                if (p.getPurchaseState() == Purchase.PurchaseState.PENDING) {
                    rispondi(call, "attesa", p.getPurchaseToken());
                    return;
                }
            }
        }
        if (c == BillingResponseCode.USER_CANCELED) rispondi(call, "annullato", null);
        else if (c == BillingResponseCode.ITEM_ALREADY_OWNED) rispondi(call, "gia", null);
        else errore(call, r);
    }

    @PluginMethod
    public void acquisti(PluginCall call) {
        collega(call, () ->
            google.queryPurchasesAsync(
                QueryPurchasesParams.newBuilder().setProductType(BillingClient.ProductType.SUBS).build(),
                (r, l) -> {
                    if (r.getResponseCode() != BillingResponseCode.OK) {
                        errore(call, r);
                        return;
                    }
                    JSArray token = new JSArray();
                    for (Purchase p : l) if (p.getPurchaseState() == Purchase.PurchaseState.PURCHASED) token.put(p.getPurchaseToken());
                    JSObject o = new JSObject();
                    o.put("token", token);
                    call.resolve(o);
                }
            )
        );
    }

    // ---------- Play Store ----------

    @PluginMethod
    public void apri(PluginCall call) {
        String url = call.getString("url", "");
        if (!url.startsWith("https://play.google.com/")) {
            call.reject("Indirizzo non valido");
            return;
        }
        try {
            getActivity().startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
            call.resolve();
        } catch (Exception e) {
            call.reject("Google Play is not available on this phone.");
        }
    }
}
