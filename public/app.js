const $ = (selector) => document.querySelector(selector);
const state = { connected: false, passed: new Set() };

async function request(path, options) {
  const response = await fetch(path, options);
  const data = await response.json();
  if (!response.ok) {
    const error = new Error(data.error || `HTTP ${response.status}`);
    error.details = data.details;
    throw error;
  }
  return data;
}

function setBadge(element, text, tone = "") {
  element.textContent = text;
  element.className = `badge ${tone}`.trim();
}

function applyStatus(status) {
  state.connected = status.connected;
  $("#redirectUri").value = status.redirectUri;
  $("#userAgent").value = status.userAgent;
  if (status.clientId && !$("#clientId").value) $("#clientId").placeholder = status.clientId;
  $("#scopes").innerHTML = status.scopes.map((scope) => `<b>${scope}</b>`).join("");
  setBadge($("#configBadge"), status.configured ? "Configured" : "Not configured", status.configured ? "good" : "");
  setBadge($("#oauthBadge"), status.connected ? "Connected" : "Waiting", status.connected ? "good" : "");
  $("#connectButton").disabled = !status.configured;
  $("#disconnectButton").hidden = !status.connected;
  document.querySelectorAll(".test button").forEach((button) => (button.disabled = !status.connected));
  $("#runAll").disabled = !status.connected;
  if (status.connected) {
    const expires = status.tokenExpiresAt ? new Date(status.tokenExpiresAt).toLocaleTimeString() : "unknown";
    $("#oauthMessage").className = "message good";
    $("#oauthMessage").textContent = `OAuth succeeded · token expires around ${expires} · refresh token ${status.hasRefreshToken ? "received" : "not received"}.`;
  }
}

function addLog(name, ok, payload) {
  const log = $("#log");
  log.querySelector(".empty-log")?.remove();
  const entry = document.createElement("article");
  entry.className = `log-entry ${ok ? "good" : "bad"}`;
  const time = new Date().toLocaleTimeString();
  entry.innerHTML = `<header><strong>${ok ? "PASS" : "FAIL"} · ${name}</strong><span>${time}</span></header><pre></pre>`;
  entry.querySelector("pre").textContent = JSON.stringify(payload, null, 2);
  log.prepend(entry);
}

function updateSummary() {
  setBadge($("#testSummary"), `${state.passed.size} / 4 passed`, state.passed.size === 4 ? "good" : "");
}

async function runTest(name) {
  const card = document.querySelector(`[data-test="${name}"]`);
  const button = card.querySelector("button:last-child");
  card.classList.remove("pass", "fail");
  card.classList.add("running");
  button.disabled = true;
  button.textContent = "Running…";
  let path = `/api/test/${name}`;
  if (name === "subreddit") path += `?name=${encodeURIComponent($("#subreddit").value.replace(/^r\//, ""))}`;
  try {
    const result = await request(path);
    state.passed.add(name);
    card.classList.add("pass");
    addLog(name, true, result);
  } catch (error) {
    state.passed.delete(name);
    card.classList.add("fail");
    addLog(name, false, { error: error.message, details: error.details });
  } finally {
    card.classList.remove("running");
    button.disabled = !state.connected;
    button.textContent = "Run test";
    updateSummary();
  }
}

$("#configForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    const status = await request("/api/config", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        clientId: $("#clientId").value,
        clientSecret: $("#clientSecret").value,
        redirectUri: $("#redirectUri").value,
        userAgent: $("#userAgent").value,
      }),
    });
    $("#clientSecret").value = "";
    applyStatus(status);
    addLog("configuration", true, { message: "Configuration accepted; secret redacted." });
  } catch (error) {
    addLog("configuration", false, { error: error.message });
  }
});

$("#connectButton").addEventListener("click", async () => {
  try {
    const { authorizeUrl } = await request("/api/oauth/start");
    window.location.assign(authorizeUrl);
  } catch (error) {
    addLog("OAuth start", false, { error: error.message });
  }
});

$("#disconnectButton").addEventListener("click", async () => {
  applyStatus(await request("/api/disconnect", { method: "POST" }));
  state.passed.clear();
  document.querySelectorAll(".test").forEach((card) => card.classList.remove("pass", "fail"));
  updateSummary();
});

document.querySelectorAll(".test").forEach((card) => {
  card.querySelector("button:last-child").addEventListener("click", () => runTest(card.dataset.test));
});

$("#runAll").addEventListener("click", async () => {
  $("#runAll").disabled = true;
  for (const name of ["identity", "subscriptions", "home", "subreddit"]) await runTest(name);
  $("#runAll").disabled = !state.connected;
});

$("#clearLog").addEventListener("click", () => {
  $("#log").innerHTML = '<div class="empty-log">Probe results will appear here.</div>';
});

const params = new URLSearchParams(location.search);
if (params.get("oauth") === "success") {
  history.replaceState({}, "", "/");
} else if (params.get("oauth") === "error") {
  $("#oauthMessage").className = "message bad";
  $("#oauthMessage").textContent = `OAuth failed: ${params.get("message") || "unknown error"}`;
  history.replaceState({}, "", "/");
}

applyStatus(await request("/api/status"));
