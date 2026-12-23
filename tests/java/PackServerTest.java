// Приём пакета на телефоне (PackServer.java) без Android. Компилировать вместе с ним:
// javac -d /tmp/ps android/native/app/src/main/java/com/signaly/svet/PackServer.java tests/java/PackServerTest.java && java -cp /tmp/ps PackServerTest
import com.signaly.svet.PackServer;
import java.io.File;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Arrays;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;

public class PackServerTest {
    static void ok(boolean v, String m) { if (!v) { System.err.println("PackServer: FAIL — " + m); System.exit(1); } }
    static String ask(int port, String head, byte[] body, int send) throws Exception {
        try (Socket s = new Socket("127.0.0.1", port)) {
            s.setSoTimeout(5000);
            s.getOutputStream().write(head.getBytes(StandardCharsets.ISO_8859_1));
            if (body != null) s.getOutputStream().write(body, 0, send);
            if (body != null && send < body.length) return "";
            return new String(s.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        }
    }
    public static void main(String[] a) throws Exception {
        File dir = Files.createTempDirectory("svet").toFile();
        LinkedBlockingQueue<Object[]> got = new LinkedBlockingQueue<>();
        PackServer p = new PackServer(dir, "Мой \"телефон\"", (f, n, from) -> got.add(new Object[] { f, n, from }));
        int port = p.start(0);
        ok(ask(port, "GET /svet HTTP/1.1\r\n\r\n", null, 0).contains("{\"app\":\"svet\",\"v\":1,\"name\":\"Мой \\\"телефон\\\"\"}"), "приветствие");
        ok(ask(port, "GET / HTTP/1.1\r\n\r\n", null, 0).startsWith("HTTP/1.1 404"), "чужой путь");
        byte[] b = new byte[2_000_000];
        for (int i = 0; i < b.length; i++) b[i] = (byte) (i * 31);
        String h = "POST /svet/pack HTTP/1.1\r\nContent-Length: " + b.length + "\r\n";
        ok(ask(port, "POST /svet/pack HTTP/1.1\r\nContent-Length: 1\r\n\r\n", new byte[1], 1).startsWith("HTTP/1.1 404"), "без заголовка X-Svet — отказ");
        ok(ask(port, "POST /svet/pack HTTP/1.1\r\nX-Svet: 1\r\n\r\n", null, 0).startsWith("HTTP/1.1 413"), "без длины — отказ");
        ask(port, h + "X-Svet: 1\r\n\r\n", b, 1000); // обрыв
        ok(got.poll(500, TimeUnit.MILLISECONDS) == null, "обрыв не считается пакетом");
        ok(ask(port, h + "X-Svet: 1\r\nX-Svet-Name: ..%2F%D0%9F%D0%B0%D0%BA%D0%B5%D1%82.svetpack\r\nX-Svet-From: PC\r\n\r\n", b, b.length).startsWith("HTTP/1.1 200"), "пакет принят");
        Object[] g = got.poll(3, TimeUnit.SECONDS);
        ok(g != null && Arrays.equals(Files.readAllBytes(((File) g[0]).toPath()), b), "содержимое");
        ok(!((String) g[1]).contains("/") && ((String) g[1]).endsWith("Пакет.svetpack") && g[2].equals("PC"), "имя: " + g[1]);
        ok(dir.list().length == 1, "лишних файлов нет: " + Arrays.toString(dir.list()));
        p.stop();
        try { ask(port, "GET /svet HTTP/1.1\r\n\r\n", null, 0); ok(false, "после остановки приём закрыт"); } catch (java.io.IOException e) { /* так и надо */ }
        System.out.println("PackServer: OK");
        System.exit(0);
    }
}
