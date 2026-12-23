import { createContext } from "react";

// True when a step was opened from Options to change one choice (story
// 473 part 2): its main button saves and goes back, with no Back button,
// no step count and Cancel in place of Save and exit.
export const SetupEditingContext = createContext(false);
