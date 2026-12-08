package excel2dmn;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.Iterator;

/** Structural JSON equality that treats 5, 5L and 5.0 as the same number. */
final class Same {
  private Same() {}

  static boolean json(JsonNode a, JsonNode b) {
    if (a.isNumber() && b.isNumber()) return a.decimalValue().compareTo(b.decimalValue()) == 0;
    if (a.isArray() && b.isArray()) {
      if (a.size() != b.size()) return false;
      for (int i = 0; i < a.size(); i++) if (!json(a.get(i), b.get(i))) return false;
      return true;
    }
    if (a.isObject() && b.isObject()) {
      if (a.size() != b.size()) return false;
      Iterator<String> names = a.fieldNames();
      while (names.hasNext()) {
        String n = names.next();
        if (!b.has(n) || !json(a.get(n), b.get(n))) return false;
      }
      return true;
    }
    return a.equals(b);
  }
}
