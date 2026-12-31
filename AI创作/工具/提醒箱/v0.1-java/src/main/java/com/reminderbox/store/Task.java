package com.reminderbox.store;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/**
 * 一条周任务。字段与浏览器端任务对象一一对应。
 *
 * <p>实例只在 {@link TaskJson} 解析时创建，之后不可修改：
 * HTTP 线程整体替换列表，调度线程读取旧列表也不会看到半改状态。</p>
 */
public final class Task {
    private final String id;
    private final String text;
    private final String note;
    private final List<String> images;
    private final String status;
    private final Long createdAt;
    private final Long updatedAt;
    private final Long testedAt;
    private final Long archivedAt;
    private final List<Feedback> feedbacks;
    private final List<String> linkedTaskIds;
    private final Double pointsTotal;
    private final Double pointsAllocated;
    private final String module;
    private final List<Step> steps;

    public Task(String id, String text, String note, List<String> images, String status,
            Long createdAt, Long updatedAt, Long testedAt, Long archivedAt,
            List<Feedback> feedbacks, List<String> linkedTaskIds,
            Double pointsTotal, Double pointsAllocated,
            String module, List<Step> steps) {
        this.id = id;
        this.text = text;
        this.note = note;
        this.images = immutableCopy(images);
        this.status = status;
        this.createdAt = createdAt;
        this.updatedAt = updatedAt;
        this.testedAt = testedAt;
        this.archivedAt = archivedAt;
        this.feedbacks = feedbacks == null
                ? Collections.<Feedback>emptyList()
                : Collections.unmodifiableList(new ArrayList<Feedback>(feedbacks));
        this.linkedTaskIds = immutableCopy(linkedTaskIds);
        this.pointsTotal = pointsTotal;
        this.pointsAllocated = pointsAllocated;
        this.module = module == null ? "" : module;
        this.steps = steps == null || steps.isEmpty()
                ? Collections.<Step>emptyList()
                : Collections.unmodifiableList(new ArrayList<Step>(steps));
    }

    private static List<String> immutableCopy(List<String> source) {
        if (source == null || source.isEmpty()) {
            return Collections.emptyList();
        }
        return Collections.unmodifiableList(new ArrayList<String>(source));
    }

    public String id() {
        return id;
    }

    public String text() {
        return text;
    }

    public String note() {
        return note;
    }

    public List<String> images() {
        return images;
    }

    public String status() {
        return status;
    }

    public Long createdAt() {
        return createdAt;
    }

    public Long updatedAt() {
        return updatedAt;
    }

    public Long testedAt() {
        return testedAt;
    }

    public Long archivedAt() {
        return archivedAt;
    }

    public List<Feedback> feedbacks() {
        return feedbacks;
    }

    public List<String> linkedTaskIds() {
        return linkedTaskIds;
    }

    public Double pointsTotal() {
        return pointsTotal;
    }

    public Double pointsAllocated() {
        return pointsAllocated;
    }

    /** 功能模块，用于筛选；没有填时为空串。 */
    public String module() {
        return module;
    }

    /** 任务点（可勾选的子步骤）。 */
    public List<Step> steps() {
        return steps;
    }
}
