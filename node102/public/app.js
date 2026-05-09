const state = {
  token: localStorage.getItem("node102Token") || "",
  me: null,
  users: [],
  groups: [],
  activeUser: null,
  activeGroup: null,
  refreshTimer: null,
  credential: ""
};

const $ = (selector) => document.querySelector(selector);

const elements = {
  loginView: $("#loginView"),
  chatView: $("#chatView"),
  loginForm: $("#loginForm"),
  loginUsername: $("#loginUsername"),
  loginPassword: $("#loginPassword"),
  loginMessage: $("#loginMessage"),
  myAvatar: $("#myAvatar"),
  roleLabel: $("#roleLabel"),
  myName: $("#myName"),
  myUsername: $("#myUsername"),
  displayNameInput: $("#displayNameInput"),
  nameForm: $("#nameForm"),
  adminPanel: $("#adminPanel"),
  createUserForm: $("#createUserForm"),
  newUsername: $("#newUsername"),
  newDisplayName: $("#newDisplayName"),
  newPassword: $("#newPassword"),
  credentialBox: $("#credentialBox"),
  credentialText: $("#credentialText"),
  copyCredentialButton: $("#copyCredentialButton"),
  createGroupForm: $("#createGroupForm"),
  newGroupName: $("#newGroupName"),
  groupList: $("#groupList"),
  userList: $("#userList"),
  refreshButton: $("#refreshButton"),
  logoutButton: $("#logoutButton"),
  backToUsersButton: $("#backToUsersButton"),
  inviteForm: $("#inviteForm"),
  inviteUserSelect: $("#inviteUserSelect"),
  activeChatName: $("#activeChatName"),
  chatStatus: $("#chatStatus"),
  messages: $("#messages"),
  messageForm: $("#messageForm"),
  messageInput: $("#messageInput"),
  sendButton: $("#sendButton")
};

async function api(path, options = {}) {
  const headers = {
    "Content-Type": "application/json",
    ...(options.headers || {})
  };

  if (state.token) {
    headers.Authorization = `Bearer ${state.token}`;
  }

  const response = await fetch(path, { ...options, headers });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.error || "เกิดข้อผิดพลาด");
  }
  return payload;
}

function showLogin(message = "") {
  state.me = null;
  state.activeUser = null;
  state.activeGroup = null;
  localStorage.removeItem("node102Token");
  clearInterval(state.refreshTimer);
  elements.loginView.classList.remove("hidden");
  elements.chatView.classList.add("hidden");
  elements.loginMessage.textContent = message;
}

function showChat() {
  elements.loginView.classList.add("hidden");
  elements.chatView.classList.remove("hidden");
  elements.chatView.classList.remove("mobile-chat-open");
}

function initial(value) {
  return (value || "?").trim().charAt(0).toUpperCase();
}

function activeTarget() {
  if (state.activeGroup) return { type: "group", item: state.activeGroup };
  if (state.activeUser) return { type: "user", item: state.activeUser };
  return null;
}

function renderProfile() {
  const me = state.me;
  elements.myAvatar.textContent = initial(me.displayName);
  elements.roleLabel.textContent = me.role === "admin" ? "Admin" : "User";
  elements.myName.textContent = me.displayName;
  elements.myUsername.textContent = `@${me.username}`;
  elements.displayNameInput.value = me.displayName;
  elements.adminPanel.classList.toggle("hidden", me.role !== "admin");
}

function renderUsers() {
  if (state.users.length === 0) {
    elements.userList.innerHTML = '<div class="empty-state">ยังไม่มีผู้ใช้อื่น</div>';
    renderInviteOptions();
    return;
  }

  elements.userList.innerHTML = "";
  for (const user of state.users) {
    const row = document.createElement("div");
    row.className = "user-row";

    const button = document.createElement("button");
    button.className = `user-item ${state.activeUser?.id === user.id ? "active" : ""}`;
    button.type = "button";
    button.innerHTML = `
      <span class="mini-avatar">${initial(user.displayName)}</span>
      <span>
        <strong></strong>
        <span></span>
      </span>
    `;
    button.querySelector("strong").textContent = user.displayName;
    button.querySelector("span span").textContent = `@${user.username}`;
    button.addEventListener("click", () => selectUser(user));
    row.appendChild(button);

    if (state.me?.role === "admin" && user.role !== "admin") {
      const deleteButton = document.createElement("button");
      deleteButton.className = "danger-icon-button";
      deleteButton.type = "button";
      deleteButton.title = "Delete account";
      deleteButton.textContent = "ลบ";
      deleteButton.addEventListener("click", async () => {
        if (!confirm(`ลบบัญชี ${user.username}? ข้อความและสมาชิกกลุ่มของบัญชีนี้จะถูกลบด้วย`)) return;
        await api(`/api/admin/users/${encodeURIComponent(user.id)}`, { method: "DELETE" });
        if (state.activeUser?.id === user.id) state.activeUser = null;
        await refreshData();
      });
      row.appendChild(deleteButton);
    }

    elements.userList.appendChild(row);
  }
  renderInviteOptions();
}

function renderGroups() {
  if (state.groups.length === 0) {
    elements.groupList.innerHTML = '<div class="empty-state small">ยังไม่มีกลุ่ม</div>';
    return;
  }

  elements.groupList.innerHTML = "";
  for (const group of state.groups) {
    const button = document.createElement("button");
    button.className = `group-item ${state.activeGroup?.id === group.id ? "active" : ""}`;
    button.type = "button";
    button.innerHTML = `
      <span class="mini-avatar">#</span>
      <span>
        <strong></strong>
        <span></span>
      </span>
    `;
    button.querySelector("strong").textContent = group.name;
    button.querySelector("span span").textContent = `${group.memberCount || 0} members`;
    button.addEventListener("click", () => selectGroup(group));
    elements.groupList.appendChild(button);
  }
}

function renderInviteOptions() {
  elements.inviteUserSelect.innerHTML = "";
  for (const user of state.users) {
    const option = document.createElement("option");
    option.value = user.id;
    option.textContent = `${user.displayName} (@${user.username})`;
    elements.inviteUserSelect.appendChild(option);
  }
}

function renderMessages(messages) {
  elements.messages.innerHTML = "";

  if (!activeTarget()) {
    elements.messages.innerHTML = '<div class="empty-state">เลือกชื่อจาก User list หรือ Groups เพื่อเริ่มคุย</div>';
    return;
  }

  if (messages.length === 0) {
    elements.messages.innerHTML = '<div class="empty-state">ยังไม่มีข้อความ เริ่มทักได้เลย</div>';
    return;
  }

  for (const message of messages) {
    const bubble = document.createElement("div");
    bubble.className = `bubble ${message.from === state.me.id ? "me" : ""}`;
    const text = document.createElement("div");
    text.textContent = message.text;
    const time = document.createElement("time");
    time.textContent = new Date(message.createdAt).toLocaleString("th-TH", {
      hour: "2-digit",
      minute: "2-digit",
      day: "2-digit",
      month: "short"
    });
    bubble.append(text, time);
    elements.messages.appendChild(bubble);
  }

  elements.messages.scrollTop = elements.messages.scrollHeight;
}

async function loadUsers() {
  const payload = await api("/api/users");
  state.users = payload.users;
  if (state.activeUser) {
    state.activeUser = state.users.find((user) => user.id === state.activeUser.id) || null;
  }
  renderUsers();
  updateComposer();
}

async function loadGroups() {
  const payload = await api("/api/groups");
  state.groups = payload.groups;
  if (state.activeGroup) {
    state.activeGroup = state.groups.find((group) => group.id === state.activeGroup.id) || null;
  }
  renderGroups();
  updateComposer();
}

async function loadMessages() {
  if (state.activeGroup) {
    const payload = await api(`/api/messages?group=${encodeURIComponent(state.activeGroup.id)}`);
    renderMessages(payload.messages);
    return;
  }
  if (state.activeUser) {
    const payload = await api(`/api/messages?with=${encodeURIComponent(state.activeUser.id)}`);
    renderMessages(payload.messages);
    return;
  }
  renderMessages([]);
}

function updateComposer() {
  const target = activeTarget();
  const hasTarget = Boolean(target);
  elements.messageInput.disabled = !hasTarget;
  elements.sendButton.disabled = !hasTarget;
  elements.activeChatName.textContent = target
    ? target.item.displayName || target.item.name
    : "เลือกผู้ใช้หรือกลุ่มจากรายการ";
  elements.chatStatus.textContent = target
    ? target.type === "group"
      ? `Group · ${target.item.memberCount || 0} members`
      : `@${target.item.username}`
    : "พร้อมใช้งาน";
  elements.inviteForm.classList.toggle("hidden", !state.activeGroup);
}

async function selectUser(user) {
  state.activeUser = user;
  state.activeGroup = null;
  elements.chatView.classList.add("mobile-chat-open");
  renderUsers();
  renderGroups();
  updateComposer();
  await loadMessages();
  elements.messageInput.focus();
}

async function selectGroup(group) {
  state.activeGroup = group;
  state.activeUser = null;
  elements.chatView.classList.add("mobile-chat-open");
  renderUsers();
  renderGroups();
  updateComposer();
  await loadMessages();
  elements.messageInput.focus();
}

async function refreshData() {
  await loadUsers();
  await loadGroups();
  await loadMessages();
}

async function boot() {
  if (!state.token) {
    showLogin();
    return;
  }

  try {
    const payload = await api("/api/me");
    state.me = payload.user;
    renderProfile();
    showChat();
    await refreshData();
    clearInterval(state.refreshTimer);
    state.refreshTimer = setInterval(async () => {
      try {
        await refreshData();
      } catch (error) {
        showLogin(error.message);
      }
    }, 2500);
  } catch (error) {
    showLogin("เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่");
  }
}

elements.loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  elements.loginMessage.textContent = "";

  try {
    const payload = await api("/api/login", {
      method: "POST",
      body: JSON.stringify({
        username: elements.loginUsername.value,
        password: elements.loginPassword.value
      })
    });
    state.token = payload.token;
    state.me = payload.user;
    localStorage.setItem("node102Token", state.token);
    elements.loginPassword.value = "";
    await boot();
  } catch (error) {
    elements.loginMessage.textContent = error.message;
  }
});

elements.nameForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const payload = await api("/api/me", {
    method: "PATCH",
    body: JSON.stringify({ displayName: elements.displayNameInput.value })
  });
  state.me = payload.user;
  renderProfile();
});

elements.createUserForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const payload = await api("/api/admin/users", {
    method: "POST",
    body: JSON.stringify({
      username: elements.newUsername.value,
      displayName: elements.newDisplayName.value,
      password: elements.newPassword.value
    })
  });

  state.credential = `username: ${payload.user.username}\npassword: ${payload.password}`;
  elements.credentialText.textContent = state.credential;
  elements.credentialBox.classList.remove("hidden");
  elements.createUserForm.reset();
  await loadUsers();
});

elements.createGroupForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const name = elements.newGroupName.value.trim();
  if (!name) return;
  const payload = await api("/api/groups", {
    method: "POST",
    body: JSON.stringify({ name })
  });
  elements.createGroupForm.reset();
  await loadGroups();
  await selectGroup(payload.group);
});

elements.inviteForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!state.activeGroup || !elements.inviteUserSelect.value) return;
  await api(`/api/groups/${encodeURIComponent(state.activeGroup.id)}/invite`, {
    method: "POST",
    body: JSON.stringify({ userId: elements.inviteUserSelect.value })
  });
  await loadGroups();
});

elements.copyCredentialButton.addEventListener("click", async () => {
  await navigator.clipboard.writeText(state.credential);
  elements.copyCredentialButton.textContent = "คัดลอกแล้ว";
  setTimeout(() => {
    elements.copyCredentialButton.textContent = "คัดลอก user/password";
  }, 1400);
});

elements.refreshButton.addEventListener("click", refreshData);

elements.logoutButton.addEventListener("click", async () => {
  try {
    await api("/api/logout", { method: "POST" });
  } finally {
    state.token = "";
    showLogin();
  }
});

elements.backToUsersButton.addEventListener("click", () => {
  elements.chatView.classList.remove("mobile-chat-open");
});

elements.messageForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const target = activeTarget();
  if (!target) return;

  const text = elements.messageInput.value.trim();
  if (!text) return;

  elements.messageInput.value = "";
  await api("/api/messages", {
    method: "POST",
    body: JSON.stringify(
      target.type === "group"
        ? { groupId: target.item.id, text }
        : { to: target.item.id, text }
    )
  });
  await loadMessages();
});

boot();
