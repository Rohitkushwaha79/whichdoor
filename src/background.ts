// Chrome can shut this worker down at any time, so it holds no state. The agent runs in the panel.
chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch((error: unknown) => console.error("Could not connect the toolbar icon to the side panel", error));
