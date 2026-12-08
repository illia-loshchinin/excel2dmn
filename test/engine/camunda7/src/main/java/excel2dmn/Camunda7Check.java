package excel2dmn;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.camunda.bpm.dmn.engine.DmnDecision;
import org.camunda.bpm.dmn.engine.DmnDecisionResult;
import org.camunda.bpm.dmn.engine.DmnEngine;
import org.camunda.bpm.dmn.engine.DmnEngineConfiguration;
import org.camunda.bpm.engine.variable.Variables;

/**
 * Parses each DMN file of a manifest with the Camunda 7 DMN engine and evaluates its cases.
 * Manifest: [{"dmn": "<path>", "cases": [{"name", "decision", "input": {...}, "expect": [rows]}]}]
 * "expect" is the list of result rows (maps of output name to value); empty when no rule matches.
 * Exits non-zero when a file does not parse or any case differs.
 */
public final class Camunda7Check {
  public static void main(String[] args) throws Exception {
    if (args.length != 1) {
      System.err.println("usage: Camunda7Check <manifest.json>");
      System.exit(2);
    }
    ObjectMapper json = new ObjectMapper();
    DmnEngine engine = DmnEngineConfiguration.createDefaultDmnEngineConfiguration().buildEngine();
    int failures = 0;
    int cases = 0;

    for (JsonNode entry : json.readTree(new File(args[0]))) {
      String file = entry.path("dmn").asText();
      Map<String, DmnDecision> byKey = new LinkedHashMap<>();
      try (InputStream in = new FileInputStream(file)) {
        for (DmnDecision d : engine.parseDecisions(in)) byKey.put(d.getKey(), d);
      } catch (RuntimeException e) {
        System.out.println("FAIL parse " + new File(file).getName() + ": " + e.getMessage());
        failures++;
        continue;
      }
      System.out.println("parsed " + new File(file).getName());

      for (JsonNode c : entry.path("cases")) {
        cases++;
        String name = new File(file).getName() + " :: " + c.path("name").asText();
        DmnDecision decision = byKey.get(c.path("decision").asText());
        if (decision == null) {
          System.out.println("FAIL " + name + ": decision not found");
          failures++;
          continue;
        }
        try {
          Map<String, Object> input = json.convertValue(c.path("input"), Map.class);
          DmnDecisionResult result = engine.evaluateDecision(decision, Variables.fromMap(input));
          List<Object> actual = new ArrayList<>();
          for (var row : result.getResultList()) actual.add(new LinkedHashMap<>(row));
          JsonNode actualNode = json.valueToTree(actual);
          if (Same.json(c.path("expect"), actualNode)) {
            System.out.println("ok   " + name);
          } else {
            System.out.println("FAIL " + name + ": expected " + c.path("expect") + " but got " + actualNode);
            failures++;
          }
        } catch (RuntimeException e) {
          System.out.println("FAIL " + name + ": " + e.getMessage());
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
