package com.reminderbox.store;

/**
 * 一条任务点，挂在任务下面作为可勾选的子项。
 *
 * <p>与积分（pointsTotal / pointsAllocated）无关，只表示任务拆出来的步骤。</p>
 */
public final class Step {
    private final String id;
    private final String text;
    private final boolean done;

    public Step(String id, String text, boolean done) {
        this.id = id;
        this.text = text;
        this.done = done;
    }

    public String id() {
        return id;
    }

    public String text() {
        return text;
    }

    public boolean done() {
        return done;
    }
}
