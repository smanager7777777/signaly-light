package com.signaly.svet;

import android.content.Context;
import android.util.AttributeSet;
import android.view.View;
import com.getcapacitor.CapacitorWebView;

/** Пока играет сценарий, страница не считается скрытой: иначе WebView замедляет её часы до раза в секунду и свет отстаёт. */
public class KeepWebView extends CapacitorWebView {

    static volatile boolean playing = false;

    public KeepWebView(Context context, AttributeSet attrs) {
        super(context, attrs);
    }

    @Override
    protected void onWindowVisibilityChanged(int visibility) {
        if (visibility != View.VISIBLE && playing) return;
        super.onWindowVisibilityChanged(visibility);
    }
}
