package org.json;

/** Заглушка для сборки VoiceLink без Android (tests/link.js): пути голоса здесь не проверяются. */
public class JSONObject {
    public JSONObject() {}
    public JSONObject(String s) {}
    public JSONObject put(String k, Object v) { return this; }
    public JSONObject put(String k, int v) { return this; }
    public int optInt(String k) { return 0; }
    public Object opt(String k) { return null; }
}
