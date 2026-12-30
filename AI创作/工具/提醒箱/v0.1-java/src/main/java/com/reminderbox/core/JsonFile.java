package com.reminderbox.core;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.AtomicMoveNotSupportedException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;

/** JSON 文件的 UTF-8 读写工具，集中处理目录创建与安全替换。 */
public final class JsonFile {
    private JsonFile() {
    }

    /** 文件不存在时返回 null；存在但必须为合法 JSON，否则让调用方决定如何降级。 */
    public static Object read(Path path) throws IOException {
        if (!Files.exists(path)) {
            return null;
        }
        byte[] bytes = Files.readAllBytes(path);
        return Json.parse(new String(bytes, StandardCharsets.UTF_8));
    }

    /**
     * 先写同目录的 .tmp 文件，再替换目标文件，避免中途退出留下半个 JSON。
     * 本地文件系统通常支持原子移动；不支持时退回普通覆盖移动。
     */
    public static void write(Path path, Object value) throws IOException {
        Path parent = path.getParent();
        if (parent != null) {
            Files.createDirectories(parent);
        }
        String json = Json.stringify(value, true) + System.lineSeparator();
        Path temporary = path.resolveSibling(path.getFileName().toString() + ".tmp");
        Files.write(temporary, json.getBytes(StandardCharsets.UTF_8));
        try {
            Files.move(temporary, path, StandardCopyOption.REPLACE_EXISTING,
                    StandardCopyOption.ATOMIC_MOVE);
        } catch (AtomicMoveNotSupportedException unsupported) {
            Files.move(temporary, path, StandardCopyOption.REPLACE_EXISTING);
        }
    }
}
