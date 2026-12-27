import com.signaly.svet.Llm;
import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import org.json.JSONArray;
import org.json.JSONObject;

/** Языковая модель телефона кодом приложения (Llm.java): java LlmTest <папка llama-server> <gguf> <warm.json> <ask.json — список тел запросов> */
public class LlmTest {

    static String text(String p) throws Exception {
        return new String(Files.readAllBytes(new File(p).toPath()), StandardCharsets.UTF_8);
    }

    public static void main(String[] a) throws Exception {
        File d = new File(a[0]), g = new File(a[1]), work = Files.createTempDirectory("svet-llm").toFile();
        String warm = text(a[2]);
        JSONArray q = new JSONArray(text(a[3]));
        for (int k = 1; k <= 2; k++) {
            Llm l = new Llm(new File(d, "llama-server"), d, work);
            long t = System.currentTimeMillis();
            l.ready(g, warm);
            System.out.println("ИТОГ Android, запуск " + k + ": " + (System.currentTimeMillis() - t) + " мс");
            for (int i = 0; i < q.length(); i++) {
                t = System.currentTimeMillis();
                JSONObject r = new JSONObject(l.ask(g, warm, q.getJSONObject(i).toString(), 60000));
                String s = r.getJSONArray("choices").getJSONObject(0).getJSONObject("message").getString("content");
                System.out.println("ИТОГ Android: " + (System.currentTimeMillis() - t) + " мс, подсказка " + r.getJSONObject("timings").optInt("prompt_n") + " · " + s);
                if (s.isEmpty()) System.exit(1);
            }
            l.stop();
            Thread.sleep(1000);
        }
        System.exit(0);
    }
}
