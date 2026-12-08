package excel2dmn;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.camunda.zeebe.dmn.DecisionEngine;
import io.camunda.zeebe.dmn.DecisionEngineFactory;
import io.camunda.zeebe.dmn.DecisionEvaluationResult;
import io.camunda.zeebe.dmn.ParsedDecisionRequirementsGraph;
import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;
import java.util.Map;
import org.agrona.DirectBuffer;
import org.msgpack.jackson.dataformat.MessagePackFactory;

/**
 * Parses each DMN file of a manifest with the Camunda 8 (Zeebe) decision engine and evaluates its cases.
 * Manifest: [{"dmn": "<path>", "cases": [{"name", "decision", "input": {...}, "expect": <output>}]}]
 * "expect" is the decision output as Zeebe stores it: an object (several outputs), a bare value
 * (one output), a list for COLLECT / RULE ORDER, or null when no rule matches.
 * Exits non-zero when a file does not parse or any case differs.
 */
public final class Camunda8Check {
  public static void main(String[] args) throws Exception {
    if (args.length != 1) {
      System.err.println("usage: Camunda8Check <manifest.json>");
      System.exit(2);
    }
    ObjectMapper json = new ObjectMapper();
    ObjectMapper msgpack = new ObjectMapper(new MessagePackFactory());
    DecisionEngine engine = DecisionEngineFactory.createDecisionEngine();
    int failures = 0;
    int cases = 0;

    for (JsonNode entry : json.readTree(new File(args[0]))) {
      String file = entry.path("dmn").asText();
      ParsedDecisionRequirementsGraph drg;
      try (InputStream in = new FileInputStream(file)) {
        drg = engine.parse(in);
      }
      if (!drg.isValid()) {
        System.out.println("FAIL parse " + new File(file).getName() + ": " + drg.getFailureMessage());
        failures++;
        continue;
      }
      System.out.println("parsed " + new File(file).getName());

      for (JsonNode c : entry.path("cases")) {
        cases++;
        String name = new File(file).getName() + " :: " + c.path("name").asText();
        Map<String, Object> input = json.convertValue(c.path("input"), Map.class);
        DecisionEvaluationResult result =
            engine.evaluateDecisionById(drg, c.path("decision").asText(), () -> input);
        if (result.isFailure()) {
          System.out.println("FAIL " + name + ": evaluation failed: " + result.getFailureMessage());
          failures++;
          continue;
        }
        DirectBuffer out = result.getOutput();
        byte[] bytes = new byte[out.capacity()];
        out.getBytes(0, bytes);
        JsonNode actual = msgpack.readTree(bytes);
        if (Same.json(c.path("expect"), actual)) {
          System.out.println("ok   " + name);
        } else {
          System.out.println("FAIL " + name + ": expected " + c.path("expect") + " but got " + actual);
          failures++;
        }
      }
    }
    // run.mjs requires this line: a crash before it (engine start-up, decoding) is a failed run,
    // even though the poms accept exit code 1 for "a case failed".
    System.out.println("done " + cases + " cases, " + failures + " failure(s)");
    if (failures > 0) System.exit(1);
  }
}
