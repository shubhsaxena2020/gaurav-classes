// Only the local hand-off page gets an opener. Never give the meeting provider access to the school tab.
try {
  const host = window.opener;
  const companion = document.getElementById("companion");
  if (host && !host.closed && ["/home", "/classes"].includes(host.location.pathname)) {
    host.location.assign(companion.href);
  }
} finally {
  window.opener = null;
  window.location.replace(document.getElementById("meeting").href);
}
