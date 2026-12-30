package com.reminderbox.core;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;

/** Java 8 兼容的输入流工具。 */
public final class Io {
    private Io() {
    }

    /**
     * 读取输入流的全部内容。
     * InputStream.readAllBytes() 从 Java 9 才有，这里用循环读取兼容 Java 8。
     */
    public static byte[] readAll(InputStream input) throws IOException {
        ByteArrayOutputStream output = new ByteArrayOutputStream();
        byte[] buffer = new byte[8192];
        int count;
        while ((count = input.read(buffer)) != -1) {
            output.write(buffer, 0, count);
        }
        return output.toByteArray();
    }
}
