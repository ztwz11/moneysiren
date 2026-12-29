// Loaded only by the app-owned server. A crash/forced quit must not orphan Node.
const desktopParent = process.ppid;
setInterval(() => {
  if (process.ppid !== desktopParent) process.exit(0);
}, 1000).unref();
