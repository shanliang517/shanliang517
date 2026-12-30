package com.reminderbox.store;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/** 一条测试反馈，随任务一起保存。 */
public final class Feedback {
    private final String id;
    private final String text;
    private final List<String> images;
    private final Long createdAt;

    public Feedback(String id, String text, List<String> images, Long createdAt) {
        this.id = id;
        this.text = text;
        this.images = images == null || images.isEmpty()
                ? Collections.<String>emptyList()
                : Collections.unmodifiableList(new ArrayList<String>(images));
        this.createdAt = createdAt;
    }

    public String id() {
        return id;
    }

    public String text() {
        return text;
    }

    public List<String> images() {
        return images;
    }

    public Long createdAt() {
        return createdAt;
    }
}
