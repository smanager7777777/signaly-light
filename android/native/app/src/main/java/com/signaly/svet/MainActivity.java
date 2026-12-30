package com.signaly.svet;

import android.graphics.Color;
import android.os.Bundle;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;
import androidx.activity.SystemBarStyle;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;
import java.util.Locale;

public class MainActivity extends BridgeActivity {

    private String insets = ""; // отступы под часы, кнопки и вырез камеры — готовой командой для страницы

    @Override
    public void onCreate(Bundle state) {
        registerPlugin(SvetPlugin.class);
        super.onCreate(state);
        if (getBridge() == null) return;
        edge();
        getBridge().getWebView().getSettings().setMediaPlaybackRequiresUserGesture(false);
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                back();
            }
        });
    }

    /**
     * Страница занимает весь экран на любом Android и любом WebView: в шторке, под часами и значками, — полоса ленты (ledbar.js).
     * Отступы страница получает числами --safe-area-inset-*. Capacitor (SystemBars, «css») на WebView старше 140 отодвигал страницу
     * вниз и числа давал нулевые — поэтому в capacitor.config.json это выключено и сделано здесь одинаково для всех.
     * Часы и значки — белые (SystemBarStyle.dark).
     */
    private void edge() {
        EdgeToEdge.enable(this, SystemBarStyle.dark(Color.TRANSPARENT), SystemBarStyle.dark(Color.TRANSPARENT));
        int bars = WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout(), ime = WindowInsetsCompat.Type.ime();
        ViewCompat.setOnApplyWindowInsetsListener(getWindow().getDecorView(), (v, in) -> {
            Insets b = in.getInsets(bars);
            int kbd = in.isVisible(ime) ? in.getInsets(ime).bottom : 0, bottom = Math.max(0, b.bottom - kbd);
            v.setPadding(0, 0, 0, kbd); // клавиатура открыта — страница над ней
            float d = getResources().getDisplayMetrics().density;
            insets = String.format(Locale.US, "(function(s){s.setProperty('--safe-area-inset-top','%.1fpx');s.setProperty('--safe-area-inset-right','%.1fpx');s.setProperty('--safe-area-inset-bottom','%.1fpx');s.setProperty('--safe-area-inset-left','%.1fpx');})(document.documentElement.style)", b.top / d, b.right / d, bottom / d, b.left / d);
            tell();
            return new WindowInsetsCompat.Builder(in).setInsets(bars, Insets.of(b.left, b.top, b.right, bottom)).build();
        });
        getBridge().addWebViewListener(new WebViewListener() {
            @Override
            public void onPageCommitVisible(WebView view, String url) {
                tell();
            }
        });
        ViewCompat.requestApplyInsets(getWindow().getDecorView());
    }

    private void tell() {
        if (getBridge() != null && !insets.isEmpty()) getBridge().getWebView().evaluateJavascript(insets, null);
    }

    /** «Назад»: сначала закрыть окно, «Музыку» или редактор, потом — свернуть; не выходить, чтобы показ не прервался. */
    private void back() {
        getBridge().getWebView().evaluateJavascript("!!(window.__back && window.__back())", (r) -> { if (!"true".equals(r)) moveTaskToBack(true); });
    }
}
