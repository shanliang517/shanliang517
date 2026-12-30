package com.reminderbox.core;

import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 一个只依赖 JDK 的小型 JSON 解析器和序列化器。
 *
 * <p>支持 JSON 标准中的对象、数组、字符串（含转义与 Unicode 转义）、数字、
 * 布尔值和 null。解析结果使用 {@link LinkedHashMap}、{@link ArrayList}、
 * {@link String}、{@link Long} / {@link BigDecimal}、{@link Boolean} 和 null 表示。
 * 使用 LinkedHashMap 是为了让写出的 config.json、store.json 字段顺序稳定，便于人工查看。</p>
 *
 * <p>这里有意不兼容 JavaScript 的非标准写法，例如单引号字符串、尾随逗号、
 * NaN 和 Infinity；格式不对时抛出 {@link JsonException}，由 HTTP 层转成 400。</p>
 */
public final class Json {
    private Json() {
    }

    /** 解析一段完整 JSON 文本；文本末尾只能有空白，不能再跟第二个值。 */
    public static Object parse(String text) {
        if (text == null) {
            throw new JsonException("JSON 文本不能为 null", 0);
        }
        Parser parser = new Parser(text);
        parser.skipWhitespace();
        Object value = parser.readValue();
        parser.skipWhitespace();
        if (!parser.atEnd()) {
            throw parser.error("JSON 值之后存在多余内容");
        }
        return value;
    }

    /** 输出紧凑 JSON，适合 HTTP 响应和企业微信请求体。 */
    public static String stringify(Object value) {
        return stringify(value, false);
    }

    /**
     * 输出 JSON。
     *
     * @param pretty true 时使用两个空格缩进，适合写入本地配置文件
     */
    public static String stringify(Object value, boolean pretty) {
        StringBuilder out = new StringBuilder();
        writeValue(value, out, pretty, 0);
        return out.toString();
    }

    private static void writeValue(Object value, StringBuilder out, boolean pretty, int depth) {
        if (value == null) {
            out.append("null");
        } else if (value instanceof String) {
            writeString((String) value, out);
        } else if (value instanceof Boolean) {
            out.append(value.toString());
        } else if (value instanceof Number) {
            writeNumber((Number) value, out);
        } else if (value instanceof Map<?, ?>) {
            writeObject((Map<?, ?>) value, out, pretty, depth);
        } else if (value instanceof Iterable<?>) {
            writeArray((Iterable<?>) value, out, pretty, depth);
        } else if (value.getClass().isArray()) {
            // 当前业务主要使用 List；补一层数组支持可避免工具方法误用时输出对象地址。
            out.append('[');
            int length = java.lang.reflect.Array.getLength(value);
            for (int i = 0; i < length; i++) {
                if (i > 0) {
                    out.append(',');
                }
                writeValue(java.lang.reflect.Array.get(value, i), out, pretty, depth + 1);
            }
            out.append(']');
        } else {
            throw new IllegalArgumentException("不支持序列化为 JSON 的类型：" + value.getClass().getName());
        }
    }

    private static void writeNumber(Number number, StringBuilder out) {
        // JSON 不允许 NaN 和正负无穷大；它们也不是合法的配置值或时间戳。
        if (number instanceof Double && !Double.isFinite(number.doubleValue())) {
            throw new IllegalArgumentException("JSON 数字不能是 NaN 或 Infinity");
        }
        if (number instanceof Float && !Float.isFinite(number.floatValue())) {
            throw new IllegalArgumentException("JSON 数字不能是 NaN 或 Infinity");
        }
        out.append(number.toString());
    }

    private static void writeObject(Map<?, ?> map, StringBuilder out, boolean pretty, int depth) {
        out.append('{');
        if (map.isEmpty()) {
            out.append('}');
            return;
        }
        if (pretty) {
            out.append('\n');
        }
        int index = 0;
        for (Map.Entry<?, ?> entry : map.entrySet()) {
            if (!(entry.getKey() instanceof String)) {
                throw new IllegalArgumentException("JSON 对象的键必须是字符串");
            }
            if (index++ > 0) {
                out.append(',');
                if (pretty) {
                    out.append('\n');
                }
            }
            indent(out, depth + 1, pretty);
            writeString((String) entry.getKey(), out);
            out.append(':');
            if (pretty) {
                out.append(' ');
            }
            writeValue(entry.getValue(), out, pretty, depth + 1);
        }
        if (pretty) {
            out.append('\n');
        }
        indent(out, depth, pretty);
        out.append('}');
    }

    private static void writeArray(Iterable<?> values, StringBuilder out, boolean pretty, int depth) {
        out.append('[');
        int index = 0;
        for (Object value : values) {
            if (index == 0 && pretty) {
                out.append('\n');
            }
            if (index > 0) {
                out.append(',');
                if (pretty) {
                    out.append('\n');
                }
            }
            indent(out, depth + 1, pretty);
            writeValue(value, out, pretty, depth + 1);
            index++;
        }
        if (index > 0 && pretty) {
            out.append('\n');
            indent(out, depth, true);
        }
        out.append(']');
    }

    private static void indent(StringBuilder out, int depth, boolean pretty) {
        if (!pretty) {
            return;
        }
        for (int i = 0; i < depth * 2; i++) {
            out.append(' ');
        }
    }

    /** 按 JSON 规则转义字符串，尤其要处理引号、反斜杠和控制字符。 */
    private static void writeString(String value, StringBuilder out) {
        out.append('"');
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            switch (c) {
                case '"':
                    out.append("\\\"");
                    break;
                case '\\':
                    out.append("\\\\");
                    break;
                case '\b':
                    out.append("\\b");
                    break;
                case '\f':
                    out.append("\\f");
                    break;
                case '\n':
                    out.append("\\n");
                    break;
                case '\r':
                    out.append("\\r");
                    break;
                case '\t':
                    out.append("\\t");
                    break;
                default:
                    if (c < 0x20) {
                        out.append(String.format("\\u%04x", (int) c));
                    } else {
                        out.append(c);
                    }
            }
        }
        out.append('"');
    }

    /** JSON 格式错误，位置用字符下标表示，方便定位请求体中的问题。 */
    public static final class JsonException extends RuntimeException {
        public JsonException(String message, int position) {
            super(message + "（位置 " + position + "）");
        }
    }

    /** 使用字符游标的递归下降解析器，不依赖正则表达式来“猜测”JSON 结构。 */
    private static final class Parser {
        private final String text;
        private int position;

        private Parser(String text) {
            this.text = text;
        }

        private boolean atEnd() {
            return position >= text.length();
        }

        private JsonException error(String message) {
            return new JsonException(message, position);
        }

        private char peek() {
            if (atEnd()) {
                throw error("JSON 意外结束");
            }
            return text.charAt(position);
        }

        private char take() {
            char c = peek();
            position++;
            return c;
        }

        private void skipWhitespace() {
            while (!atEnd()) {
                char c = text.charAt(position);
                if (c == ' ' || c == '\n' || c == '\r' || c == '\t') {
                    position++;
                } else {
                    break;
                }
            }
        }

        private Object readValue() {
            if (atEnd()) {
                throw error("缺少 JSON 值");
            }
            switch (peek()) {
                case '{':
                    return readObject();
                case '[':
                    return readArray();
                case '"':
                    return readString();
                case 't':
                    readLiteral("true");
                    return Boolean.TRUE;
                case 'f':
                    readLiteral("false");
                    return Boolean.FALSE;
                case 'n':
                    readLiteral("null");
                    return null;
                default:
                    char c = peek();
                    if (c == '-' || (c >= '0' && c <= '9')) {
                        return readNumber();
                    }
                    throw error("无法识别的 JSON 值");
            }
        }

        private Map<String, Object> readObject() {
            take(); // {
            LinkedHashMap<String, Object> result = new LinkedHashMap<String, Object>();
            skipWhitespace();
            if (!atEnd() && peek() == '}') {
                take();
                return result;
            }
            while (true) {
                skipWhitespace();
                if (atEnd() || peek() != '"') {
                    throw error("对象键必须是双引号字符串");
                }
                String key = readString();
                skipWhitespace();
                if (atEnd() || take() != ':') {
                    throw error("对象键之后缺少冒号");
                }
                skipWhitespace();
                // 与常见 JSON 实现一致：同名键出现时，后一个值覆盖前一个值。
                result.put(key, readValue());
                skipWhitespace();
                if (atEnd()) {
                    throw error("对象缺少右花括号");
                }
                char separator = take();
                if (separator == '}') {
                    return result;
                }
                if (separator != ',') {
                    throw error("对象成员之间缺少逗号");
                }
            }
        }

        private List<Object> readArray() {
            take(); // [
            ArrayList<Object> result = new ArrayList<Object>();
            skipWhitespace();
            if (!atEnd() && peek() == ']') {
                take();
                return result;
            }
            while (true) {
                skipWhitespace();
                result.add(readValue());
                skipWhitespace();
                if (atEnd()) {
                    throw error("数组缺少右方括号");
                }
                char separator = take();
                if (separator == ']') {
                    return result;
                }
                if (separator != ',') {
                    throw error("数组元素之间缺少逗号");
                }
            }
        }

        private String readString() {
            take(); // 开头双引号
            StringBuilder result = new StringBuilder();
            while (!atEnd()) {
                char c = take();
                if (c == '"') {
                    return result.toString();
                }
                if (c == '\\') {
                    result.append(readEscape());
                } else {
                    if (c < 0x20) {
                        throw error("字符串中不能直接包含控制字符");
                    }
                    result.append(c);
                }
            }
            throw error("字符串缺少结束双引号");
        }

        private char readEscape() {
            if (atEnd()) {
                throw error("字符串转义意外结束");
            }
            char escaped = take();
            switch (escaped) {
                case '"':
                case '\\':
                case '/':
                    return escaped;
                case 'b':
                    return '\b';
                case 'f':
                    return '\f';
                case 'n':
                    return '\n';
                case 'r':
                    return '\r';
                case 't':
                    return '\t';
                case 'u':
                    return readUnicodeEscape();
                default:
                    throw error("不支持的字符串转义：\\" + escaped);
            }
        }

        private char readUnicodeEscape() {
            if (position + 4 > text.length()) {
                throw error("Unicode 转义必须包含四位十六进制数字");
            }
            int value = 0;
            for (int i = 0; i < 4; i++) {
                char c = take();
                int digit = Character.digit(c, 16);
                if (digit < 0) {
                    throw error("Unicode 转义包含非十六进制字符");
                }
                value = value * 16 + digit;
            }
            return (char) value;
        }

        private void readLiteral(String literal) {
            if (position + literal.length() > text.length()
                    || !text.regionMatches(position, literal, 0, literal.length())) {
                throw error("无效的字面量，应为 " + literal);
            }
            position += literal.length();
        }

        private Number readNumber() {
            int start = position;
            if (peek() == '-') {
                take();
                if (atEnd()) {
                    throw error("负号之后缺少数字");
                }
            }

            // 整数部分只允许 0，或非零数字开头的一串数字；拒绝 01 这类非标准写法。
            if (peek() == '0') {
                take();
            } else {
                char first = peek();
                if (first < '1' || first > '9') {
                    throw error("数字格式不正确");
                }
                while (!atEnd() && Character.isDigit(peek())) {
                    take();
                }
            }

            boolean decimal = false;
            if (!atEnd() && peek() == '.') {
                decimal = true;
                take();
                if (atEnd() || !Character.isDigit(peek())) {
                    throw error("小数点之后至少需要一个数字");
                }
                while (!atEnd() && Character.isDigit(peek())) {
                    take();
                }
            }

            if (!atEnd() && (peek() == 'e' || peek() == 'E')) {
                decimal = true;
                take();
                if (!atEnd() && (peek() == '+' || peek() == '-')) {
                    take();
                }
                if (atEnd() || !Character.isDigit(peek())) {
                    throw error("科学计数法指数部分至少需要一个数字");
                }
                while (!atEnd() && Character.isDigit(peek())) {
                    take();
                }
            }

            String token = text.substring(start, position);
            try {
                if (decimal) {
                    return new BigDecimal(token);
                }
                try {
                    // 时间戳和端口通常是整数；优先 Long，避免大整数被改成科学计数法。
                    return Long.valueOf(token);
                } catch (NumberFormatException tooLargeForLong) {
                    return new BigDecimal(token);
                }
            } catch (NumberFormatException invalid) {
                throw new JsonException("数字格式不正确", start);
            }
        }
    }
}
