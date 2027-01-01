package com.signaly.svet;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;

/** Настоящая дверь телефона (VoiceLink + GameLink) без Android (tests/game-net.js). */
public class GameLinkRun {
    public static void main(String[] a) throws Exception {
        PrintStream out = new PrintStream(System.out, true, "UTF-8");
        VoiceLink v = new VoiceLink();
        GameLink g = new GameLink(() -> { });
        v.game = g;
        out.println("port\t" + v.start(0));
        BufferedReader in = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
        for (String s; (s = in.readLine()) != null; ) {
            String[] c = s.split("\t", 3);
            if (c[0].equals("send")) g.send(c[1], c[2]);
            if (c[0].equals("list")) {
                StringBuilder b = new StringBuilder();
                for (String x : g.list()) b.append(b.length() > 0 ? "," : "").append("{\"id\":\"").append(x, 0, x.indexOf('\t')).append("\",\"st\":").append(x.substring(x.indexOf('\t') + 1)).append("}");
                out.println("list\t[" + b + "]");
            }
        }
        System.exit(0);
    }
}
