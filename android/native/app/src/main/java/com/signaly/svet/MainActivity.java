package com.signaly.svet;

import android.os.Bundle;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle state) {
        registerPlugin(SvetPlugin.class);
        super.onCreate(state);
        if (getBridge() == null) return;
        getBridge().getWebView().getSettings().setMediaPlaybackRequiresUserGesture(false);
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                back();
            }
        });
    }

    /** «Назад»: сначала закрыть редактор, потом — свернуть; не выходить, чтобы показ не прервался. */
    private void back() {
        getBridge().getWebView().evaluateJavascript("!!(window.__back && window.__back())", (r) -> { if (!"true".equals(r)) moveTaskToBack(true); });
    }
}
