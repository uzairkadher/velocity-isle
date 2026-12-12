/** Per-game platform settings. Ids come from each portal's developer dashboard; never guess them. */
export const PLATFORM_CONFIG = {
  /** Prefix of this game's storage keys: saves made before an SDK existed are copied into the account once. */
  savePrefix: 'velocityisle.',
  /** Ghost recordings live in browser-local storage only, never in the cloud store (see main.js). */
  ghostPrefix: 'velocityisle.ghost.',
  /** The longest platform.init() may hold up the boot, in ms (the adapters give up sooner on their own). */
  initTimeout: 12000,
  /**
   * Leaderboard board ids by game-side key ('bestLap', 'bestTotal',
   * 'eventBest'). EMPTY on purpose: ids come from the CrazyGames developer
   * dashboard (owner step: create the boards there, confirm each board's
   * score format - time ascending for these - then fill the ids in here).
   * While a key has no id, platform.submitScore/getLeaderboard are guarded
   * no-ops and the local Records card is the leaderboard. Never guess ids.
   */
  leaderboardIds: {},
};
