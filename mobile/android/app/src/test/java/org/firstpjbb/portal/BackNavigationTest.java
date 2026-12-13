package org.firstpjbb.portal;

import static org.firstpjbb.portal.BackNavigation.Action.EXIT;
import static org.firstpjbb.portal.BackNavigation.Action.GO_BACK;
import static org.firstpjbb.portal.BackNavigation.Action.SHOW_EXIT_HINT;
import static org.junit.Assert.assertEquals;

import org.junit.Test;

public class BackNavigationTest {
    private final BackNavigation navigation = new BackNavigation();

    @Test
    public void historyTakesPriorityAndClearsAnyExitPrompt() {
        assertEquals(SHOW_EXIT_HINT, navigation.press(false, 100L));
        assertEquals(GO_BACK, navigation.press(true, 200L));
        assertEquals(SHOW_EXIT_HINT, navigation.press(false, 300L));
    }

    @Test
    public void exitsOnlyOnSecondPressAtRootWithinWindow() {
        assertEquals(SHOW_EXIT_HINT, navigation.press(false, 100L));
        assertEquals(EXIT, navigation.press(false, 500L));
        assertEquals(SHOW_EXIT_HINT, navigation.press(false, 600L));
    }

    @Test
    public void expiredOrResetPromptRequiresAnotherFirstPress() {
        assertEquals(SHOW_EXIT_HINT, navigation.press(false, 100L));
        assertEquals(SHOW_EXIT_HINT, navigation.press(false, 100L + BackNavigation.EXIT_WINDOW_MS));
        navigation.reset();
        assertEquals(SHOW_EXIT_HINT, navigation.press(false, 200L + BackNavigation.EXIT_WINDOW_MS));
    }
}
