import { UnclipFindController } from "./controller";

const STATE_KEY = "__unclipFindContentStateV1__";

interface ContentState {
  controller: UnclipFindController | null;
}

type UnclipWindow = Window & { [STATE_KEY]?: ContentState };

const pageWindow = window as UnclipWindow;
let state = pageWindow[STATE_KEY];

if (!state) {
  state = { controller: null };
  Object.defineProperty(pageWindow, STATE_KEY, {
    value: state,
    configurable: false,
    enumerable: false,
    writable: false,
  });
}

if (state.controller) {
  state.controller.destroy();
} else {
  const sharedState = state;
  sharedState.controller = new UnclipFindController(() => {
    sharedState.controller = null;
  });
}
