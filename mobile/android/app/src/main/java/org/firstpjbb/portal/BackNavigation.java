package org.firstpjbb.portal;

final class BackNavigation {
    static final long EXIT_WINDOW_MS = 2_000L;

    enum Action { GO_BACK, SHOW_EXIT_HINT, EXIT }

    private long exitDeadline;

    Action press(boolean hasHistory, long now) {
        if (hasHistory) {
            reset();
            return Action.GO_BACK;
        }
        if (now < exitDeadline) {
            reset();
            return Action.EXIT;
        }
        exitDeadline = now + EXIT_WINDOW_MS;
        return Action.SHOW_EXIT_HINT;
    }

    void reset() {
        exitDeadline = 0L;
    }
}
