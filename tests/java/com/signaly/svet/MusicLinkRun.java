package com.signaly.svet;

import java.io.BufferedReader;
import java.io.File;
import java.io.InputStreamReader;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;

/** Настоящая дверь телефона (VoiceLink + MusicLink) без Android, команды — строками «имя\tключ\tзначение» (tests/fake-phone.js, java). */
public class MusicLinkRun {
    public static void main(String[] a) throws Exception {
        PrintStream out = new PrintStream(System.out, true, "UTF-8");
        VoiceLink v = new VoiceLink();
        MusicLink m = new MusicLink(Files.createTempDirectory("svet-ml").toFile(), what -> { synchronized (out) { out.println("say\t" + what); } });
        v.music = m;
        out.println("port\t" + v.start(0));
        BufferedReader in = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
        for (String s; (s = in.readLine()) != null; ) {
            String[] c = s.split("\t", 3);
            String r = "";
            if (c[0].equals("want")) m.want(c[2]);
            if (c[0].equals("part")) { byte[] b = Files.readAllBytes(new File(c[2]).toPath()); int h = b.length / 2; m.part(c[1], java.util.Arrays.copyOf(b, h), true, false); m.part(c[1], java.util.Arrays.copyOfRange(b, h, b.length), false, true); }
            if (c[0].equals("drop")) m.drop(c[1]);
            if (c[0].equals("used")) m.used(c[1]);
            if (c[0].equals("take")) r = m.take(c[1]);
            if (c[0].equals("info")) r = m.on() + "\t" + m.bye() + "\t" + String.join(",", m.done()) + "\t" + m.state();
            synchronized (out) { out.println("ok\t" + r); }
        }
        System.exit(0);
    }
}
