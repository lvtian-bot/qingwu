const test = require("node:test");
const assert = require("node:assert/strict");
const { loadTs } = require("./helpers/load-ts.cjs");

// 只替换 React 调度与宿主边界，执行实际 hooks 和事件折算代码。
function hookHarness() {
  const slots = [];
  let cursor = 0;
  let effects = [];
  const same = (a, b) =>
    a && b && a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
  const react = {
    useState(initial) {
      const i = cursor++;
      if (!slots[i]) {
        const slot = { value: initial };
        slot.set = (next) => {
          slot.value = typeof next === "function" ? next(slot.value) : next;
        };
        slots[i] = slot;
      }
      return [slots[i].value, slots[i].set];
    },
    useRef(initial) {
      const i = cursor++;
      return (slots[i] ??= { current: initial });
    },
    useCallback(fn, deps) {
      const i = cursor++;
      if (!slots[i] || !same(slots[i].deps, deps)) slots[i] = { fn, deps };
      return slots[i].fn;
    },
    useEffect(fn, deps) {
      const i = cursor++;
      if (!slots[i] || !same(slots[i].deps, deps)) {
        const previous = slots[i];
        slots[i] = { deps };
        effects.push(() => {
          previous?.cleanup?.();
          slots[i].cleanup = fn();
        });
      }
    },
  };
  return {
    react,
    render(fn) {
      cursor = 0;
      return fn();
    },
    commit() {
      const pending = effects;
      effects = [];
      pending.forEach((fn) => fn());
    },
    unmount() {
      slots.forEach((slot) => slot?.cleanup?.());
    },
  };
}

function mockImageFile(name, sizeBytes) {
  const file = new File([new Uint8Array([1])], name, { type: "image/png" });
  Object.defineProperty(file, "size", { value: sizeBytes });
  return file;
}

function loadRealImagesConstants() {
  const { createTranslate } = loadTs("src/renderer/src/i18n/core.ts");
  const zhDict = loadTs("src/renderer/src/i18n/locales/zh-CN/index.ts").default;
  const zhTranslate = createTranslate(zhDict, zhDict);
  const images = loadTs("src/renderer/src/native/images.tsx", {
    react: hookHarness().react,
    "../i18n": { useT: () => zhTranslate },
    "./rpc": { rpc: async () => { throw new Error("unexpected rpc"); } },
  });
  return { images, zhTranslate };
}

function draftHarness(sessionId = "A") {
  const h = hookHarness();
  const currentIdRef = { current: sessionId };
  const errors = [];
  const { images, zhTranslate } = loadRealImagesConstants();
  const { useComposerDrafts } = loadTs(
    "src/renderer/src/native/useComposerDrafts.ts",
    {
      react: h.react,
      "../i18n": { useT: () => zhTranslate },
      "./images": {
        isSupportedImage: (file) => file.type === "image/png",
        getImageMediaType: (file) => file.type,
        MAX_IMAGE_BYTES: images.MAX_IMAGE_BYTES,
        MAX_IMAGES_PER_MESSAGE: images.MAX_IMAGES_PER_MESSAGE,
        MAX_TOTAL_IMAGE_BYTES: images.MAX_TOTAL_IMAGE_BYTES,
        fileToBase64: async () => "AQ==",
      },
    },
  );
  const setError = (message) => errors.push(message);
  const render = () =>
    h.render(() => useComposerDrafts({ currentIdRef, setError }));
  return {
    errors,
    render,
    select(id) {
      currentIdRef.current = id;
      render().loadForSession(id);
    },
    submit(targetId = currentIdRef.current) {
      const d = render();
      return d.clearForSubmit(
        targetId,
        d.captureForSubmit(currentIdRef.current),
      );
    },
  };
}

test("A 发送失败时只恢复 A 草稿，B 输入及附件不被覆盖", () => {
  const h = draftHarness();
  h.render().handleInputChange("A 的消息");
  const token = h.submit();
  h.select("B");
  h.render().handleInputChange("B 未完成");
  const images = [{ id: "image-A", previewUrl: "data:image/png;base64,AA==" }];
  h.render().restoreAfterFailure(token, "A 的消息", images);
  assert.equal(h.render().input, "B 未完成");
  assert.deepEqual(h.render().draftImages, []);
  h.select("A");
  assert.equal(h.render().input, "A 的消息");
  assert.deepEqual(h.render().draftImages, images);
});

test("同会话发送后继续编辑或主动清空，旧失败不覆盖新草稿", () => {
  for (const next of ["新输入", ""]) {
    const h = draftHarness();
    h.render().handleInputChange("旧输入");
    const token = h.submit();
    h.render().handleInputChange("新输入");
    h.render().handleInputChange(next);
    h.render().restoreAfterFailure(token, "旧输入", []);
    assert.equal(h.render().input, next);
    h.select("B");
    h.select("A");
    assert.equal(h.render().input, next);
  }
});

test("发送后新加图片使旧回滚失效，图片异步读取不会串入其他会话", async () => {
  const h = draftHarness();
  h.render().handleInputChange("待发送");
  const token = h.submit();
  h.render().handleAddImages([
    new File([new Uint8Array([1])], "新图片.png", { type: "image/png" }),
  ]);
  const imageId = h.render().draftImages[0].id;
  h.select("B");
  await tick();
  h.render().restoreAfterFailure(token, "待发送", []);
  assert.deepEqual(h.render().draftImages, []);
  h.select("A");
  assert.equal(h.render().input, "");
  assert.equal(h.render().draftImages[0].base64, "AQ==");
  h.render().handleRemoveDraftImage(imageId);
  h.render().restoreAfterFailure(token, "待发送", []);
  assert.deepEqual(h.render().draftImages, []);
  assert.equal(h.render().input, "");
});

test("连续发送和删除会话使旧失败恢复凭据失效", () => {
  const h = draftHarness();
  h.render().handleInputChange("第一条");
  const first = h.submit();
  h.render().handleInputChange("第二条");
  const second = h.submit();
  h.render().restoreAfterFailure(first, "第一条", []);
  assert.equal(h.render().input, "");
  h.render().discardFor("A");
  h.render().restoreAfterFailure(second, "第二条", []);
  h.select("A");
  assert.equal(h.render().input, "");
});

test("首次发送清除空白页草稿，失败恢复到创建的会话", () => {
  const h = draftHarness(null);
  h.render().handleInputChange("首次消息");
  const source = h.render().captureForSubmit(null);
  h.select("created");
  const token = h.render().clearForSubmit("created", source);
  h.select(null);
  assert.equal(h.render().input, "");
  h.render().restoreAfterFailure(token, "首次消息", []);
  assert.equal(h.render().input, "");
  h.select("created");
  assert.equal(h.render().input, "首次消息");
});

test("创建会话期间的新编辑与目标会话已有草稿均被保留", () => {
  const h = draftHarness(null);
  h.render().handleInputChange("提交内容");
  const source = h.render().captureForSubmit(null);
  h.render().handleInputChange("等待期间的新输入");
  assert.equal(h.render().clearForSubmit("created", source), null);
  assert.equal(h.render().input, "等待期间的新输入");
  const latest = h.render().captureForSubmit(null);
  h.select("created");
  h.render().handleInputChange("目标原有草稿");
  assert.equal(h.render().clearForSubmit("created", latest), null);
  assert.equal(h.render().input, "目标原有草稿");
  h.select(null);
  assert.equal(h.render().input, "");
});

const tick = () => new Promise((resolve) => setImmediate(resolve));
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function selectionHarness() {
  const h = hookHarness();
  const catalog = deferred();
  const calls = [];
  const { useModelSelection } = loadTs("src/renderer/src/native/useModelSelection.ts", {
    react: { ...h.react, useMemo: (compute, deps) => h.react.useCallback(compute, deps)() },
    "./rpc": {
      async rpc(endpoint, args) {
        calls.push({ endpoint, args });
        if (endpoint === "permissionPresets/catalog") return catalog.promise;
        if (endpoint === "settings/describe") return {
          writable: true,
          namespaces: [{ ns: "permission", revision: 7, value: { defaultPreset: "read-only" } }],
        };
      },
    },
  });
  const sessions = new Map([
    ["A", { sessionId: "A", projections: { values: {
      permissions: { currentValue: "custom" }, modelSelection: { next: { model: "a" } },
    } } }],
    ["B", { sessionId: "B", projections: { values: {
      permissions: {}, modelSelection: { lastUsed: { model: "b" } },
    } } }],
  ]);
  function render(currentId = null) {
    const currentSession = sessions.get(currentId) ?? null;
    const result = h.render(() => useModelSelection({ currentSession, currentId }));
    h.commit();
    return result;
  }
  render();
  return { render, catalog, calls };
}

test("切换会话时模型跟随当前摘要，摘要尚未返回时不借用空白页选择", async () => {
  const { render, catalog } = selectionHarness();
  catalog.resolve({ options: [], defaultOptions: [] });
  await tick();
  render().handleModelPick({ model: "draft" });
  assert.equal(render("A").currentModelSelection.model, "a");
  assert.equal(render("B").currentModelSelection.model, "b");
  assert.equal(render("missing").currentModelSelection, null);
  assert.equal(render().currentModelSelection.model, "draft");
});

test("会话和空白页分别使用权限目录的两组选项，目录返回不重读默认设置", async () => {
  const { render, catalog, calls } = selectionHarness();
  await tick();
  assert.equal(render().currentPermission.currentValue, "read-only");
  const options = [{ value: "custom", name: "自定义" }];
  const defaultOptions = [{ value: "read-only", name: "只读" }, { value: "other", name: "其他" }];
  catalog.resolve({ options, defaultOptions, defaultPreset: "other" });
  await tick();
  assert.deepEqual(render("A").currentPermission, { options, currentValue: "custom" });
  assert.equal(render("B").currentPermission.currentValue, "read-only");
  assert.equal(render("missing").currentPermission, null);
  const empty = render();
  assert.equal(empty.currentPermission.currentValue, "read-only");
  assert.deepEqual(empty.currentPermission.options, defaultOptions);
  assert.equal(calls.filter((c) => c.endpoint === "settings/describe").length, 1);
  empty.handlePermissionPick("other");
  await tick();
  assert.deepEqual(calls.find((c) => c.endpoint === "settings/mutate").args, {
    ns: "permission",
    ops: [{ op: "set", path: ["defaultPreset"], value: "other" }],
    expectedRevision: 7,
  });
  assert.equal(calls.filter((c) => c.endpoint === "settings/describe").length, 2);
});

test("权限目录不可用或选项为空时保留内置选项和各自的当前值", async () => {
  for (const failed of [true, false]) {
    const { render, catalog } = selectionHarness();
    if (failed) catalog.reject(new Error("目录不可用"));
    else catalog.resolve({ options: [], defaultOptions: [] });
    await tick();
    for (const [id, expected] of [["A", "custom"], [null, "read-only"]]) {
      const { currentValue, options } = render(id).currentPermission;
      assert.equal(currentValue, expected);
      assert.deepEqual(options.map((o) => o.value), ["workspace-write", "read-only", "danger-full-access"]);
    }
  }
});

const record = (seq) => ({
  type: "event",
  event: { seq, time: seq, type: "turn/start", data: {} },
});

function streamHarness(workspaceRpc, { delayGlobal = false } = {}) {
  const h = hookHarness();
  const listeners = new Set();
  const connectionListeners = new Set();
  const globals = [];
  const notices = [];
  let translate = loadTs("src/renderer/src/i18n/index.tsx").fallbackTranslate;
  const opens = [];
  const pages = [];
  const errors = [];
  const cancelled = [];
  const currentIdRef = { current: "A" };
  let anchors = 0;
  global.window = {
    qingwu: {
      dshStreamOpen(endpoint, payload) {
        if (endpoint !== "session/follow") {
          const pending = deferred();
          globals.push({ endpoint, ...pending });
          if (!delayGlobal) pending.resolve(endpoint);
          return pending.promise;
        }
        const pending = deferred();
        opens.push({ ...pending, payload });
        return pending.promise;
      },
      dshStreamCancel(id) {
        cancelled.push(id);
      },
      onDshStreamItem(fn) {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
      onDshConnectionChanged(fn) {
        connectionListeners.add(fn);
        return () => connectionListeners.delete(fn);
      },
      showNotification(notice) { notices.push(notice); },
    },
  };
  const { useEngineStreams } = loadTs(
    "src/renderer/src/native/useEngineStreams.ts",
    {
      react: h.react,
      "../i18n": { useT: () => translate },
      "./ContextMeter": { movesContextMeter: () => false },
      "./rpc": {
        toErrMsg: (err) => err.message,
        rpc(endpoint, payload) {
          if (endpoint.startsWith("workspace/")) return workspaceRpc(endpoint, payload);
          if (endpoint === "session/page") {
            const pending = deferred();
            pages.push({ ...pending, payload });
            return pending.promise;
          }
          return Promise.resolve([]);
        },
      },
    },
  );
  const options = {
    currentIdRef,
    setCurrentId: (id) => {
      currentIdRef.current = id;
    },
    setError: (error) => errors.push(error),
    onSessionSwitched: () => {},
    onSessionRemoved: () => {},
    capturePrependAnchor: () => {
      anchors++;
    },
  };
  const render = () =>
    h.render(() =>
      useEngineStreams({ ...options, currentId: currentIdRef.current }),
    );
  const emit = (streamId, value) =>
    listeners.forEach((fn) =>
      fn({ streamId, endpoint: "session/follow", value }),
    );
  const snapshot = (streamId, seq = 10) =>
    emit(streamId, {
      type: "snapshot",
      records: [record(seq)],
      cursor: seq,
      hasMore: true,
    });
  return {
    render,
    opens,
    globals,
    notices,
    unmount: h.unmount,
    changeLanguage(language) {
      translate = (key) => language + "/" + key;
      render();
      h.commit();
    },
    connection: (connected) => connectionListeners.forEach((fn) => fn(connected)),
    stream: (endpoint, value, streamId = endpoint) =>
      listeners.forEach((fn) => fn({ endpoint, value, streamId })),
    pages,
    errors,
    cancelled,
    emit,
    workspace(value) { this.stream("workspace/follow", value); },
    remote(event, ...args) { this.stream("$events", { type: "emit", event, args }); },
    get currentId() { return currentIdRef.current; },
    snapshot,
    get anchors() {
      return anchors;
    },
    select(id) {
      currentIdRef.current = id;
      render();
      h.commit();
      return render();
    },
    async connect(id = "A", streamId = id) {
      this.select(id);
      opens.at(-1).resolve(streamId);
      await tick();
      snapshot(streamId);
      return render();
    },
  };
}

test("定时任务跟随全局通知刷新，忽略旧目录回复，断线后等重连再读取", async () => {
  const streams = streamHarness();
  await streams.connect();
  const page = hookHarness();
  const reads = [];
  const { useScheduleTasks } = loadTs("src/renderer/src/native/useScheduleTasks.ts", {
    react: page.react,
    "../i18n": { useT: () => (key) => key },
    "./rpc": { rpc(endpoint) {
      assert.equal(endpoint, "schedule/catalog");
      const read = deferred();
      reads.push(read);
      return read.promise;
    } },
  });
  function render(connected = true) {
    const { scheduleChangeCount } = streams.render();
    const state = page.render(() => useScheduleTasks(scheduleChangeCount, connected));
    page.commit();
    return state;
  }
  render();
  streams.remote("unrelated");
  render();
  assert.equal(reads.length, 1);
  streams.remote("schedule/changed");
  render();
  assert.equal(reads.length, 2);
  reads[1].resolve([{ id: "new" }]);
  reads[0].resolve([{ id: "old" }]);
  await tick();
  assert.deepEqual(render().entries, [{ id: "new" }]);
  streams.remote("schedule/changed");
  render();
  render(false);
  reads[2].reject(new Error("旧连接"));
  await tick();
  streams.remote("schedule/changed");
  assert.equal(render(false).loadError, null);
  assert.equal(reads.length, 3);
  render();
  assert.equal(reads.length, 4);
  reads[3].resolve([]);
  await tick();
  assert.deepEqual(render().entries, []);
  page.unmount();
  streams.unmount();
});

test("切换语言保留全局流和当前会话，通知用最新语言，卸载取消全部订阅", async () => {
  const h = streamHarness();
  await h.connect();
  for (const lang of ["en", "zh", "en"]) h.changeLanguage(lang);
  assert.deepEqual(h.globals.map((s) => s.endpoint), ["$events", "workspace/follow"]);
  assert.equal(h.opens.length, 1);
  assert.deepEqual(h.cancelled, []);
  h.stream("$events", { type: "ready", clientId: "client" });
  h.stream("$events", { type: "waterfall", event: "approval/request", eventId: "a" });
  assert.deepEqual(h.notices.map((n) => n.title), ["en/chat.notify.pendingTitle"]);
  h.unmount();
  assert.deepEqual(h.cancelled.sort(), ["$events", "A", "workspace/follow"]);
  h.stream("$events", { type: "waterfall", event: "approval/request", eventId: "b" });
  assert.equal(h.notices.length, 1);
});

test("全局流首帧早于打开回执时按流号回放，忽略旧流和其他端点的错误", async () => {
  const h = streamHarness(undefined, { delayGlobal: true });
  h.select(null);
  h.changeLanguage("en");
  h.stream("$events", { type: "ready", clientId: "client" }, "new");
  h.stream("$events", { type: "ready", clientId: "other" }, "old");
  h.stream("$events", { type: "waterfall", event: "approval/request", eventId: "a" }, "old");
  h.stream("workspace/follow", { type: "pinned", pinnedSessionIds: ["A"] }, "ws");
  assert.equal(h.render().currentEventsClientId(), null);
  h.globals[1].resolve("ws");
  h.globals[0].resolve("new");
  await tick();
  assert.equal(h.render().currentEventsClientId(), "client");
  assert.deepEqual(h.render().pinnedSessionIds, ["A"]);
  h.stream("workspace/follow", { type: "pinned", pinnedSessionIds: [] }, "old");
  h.stream("$events", { type: "waterfall", event: "user-questions/request", eventId: "q" }, "old");
  const error = { type: "stream/error", error: { message: "流错误" } };
  h.stream("$events", error, "old");
  h.stream("job/follow", error);
  assert.deepEqual(h.notices, []);
  assert.deepEqual(h.errors, []);
  assert.deepEqual(h.render().pinnedSessionIds, ["A"]);
  h.stream("$events", error, "new");
  assert.deepEqual(h.errors, ["流错误"]);
  assert.equal(h.render().currentEventsClientId(), null);
});

test("回执前断线丢弃旧连接首帧，工作区打开失败不影响事件流", async () => {
  const h = streamHarness(undefined, { delayGlobal: true });
  h.select(null);
  h.stream("$events", { type: "ready", clientId: "old" });
  h.connection(false);
  h.globals[0].resolve("$events");
  h.globals[1].reject(new Error("工作区不可用"));
  await tick();
  assert.equal(h.render().currentEventsClientId(), null);
  assert.match(h.errors[0], /工作区不可用/);
  h.connection(true);
  h.stream("$events", { type: "ready", clientId: "new" });
  assert.equal(h.render().currentEventsClientId(), "new");
  h.unmount();
  assert.deepEqual(h.cancelled, ["$events"]);
});

test("先卸载再收到全局流回执，补取消迟到的流且不报旧错误", async () => {
  const h = streamHarness(undefined, { delayGlobal: true });
  h.select(null);
  h.unmount();
  h.globals[0].resolve("late");
  h.globals[1].reject(new Error("过期"));
  await tick();
  assert.deepEqual(h.cancelled, ["late"]);
  assert.deepEqual(h.errors, []);
});

test("重连重发审批和问答只提醒一次，保留原卡片并使用新连接回执", async () => {
  const h = streamHarness();
  await h.connect();
  const deliver = (clientId) => {
    h.stream("$events", { type: "ready", clientId });
    for (const event of ["approval/request", "user-questions/request"]) {
      h.stream("$events", { type: "waterfall", event, eventId: event, agentId: "A" });
    }
  };
  deliver("first");
  const initial = h.render();
  h.connection(false);
  assert.equal(initial.currentEventsClientId(), null);
  h.connection(true);
  deliver("second");
  assert.equal(initial.currentEventsClientId(), "second");
  assert.equal(h.notices.length, 2);
  assert.equal(h.render().approvals, initial.approvals);
  assert.equal(h.render().questions, initial.questions);
  h.stream("$events", { type: "cancel", eventId: "approval/request" });
  h.render().removePending("user-questions/request");
  assert.deepEqual(h.render().approvals, []);
  assert.deepEqual(h.render().questions, []);
});

test("外部删除只清除被删会话的摘要和选中状态", async () => {
  const h = streamHarness();
  await h.connect("A");
  h.remote("api-session/added", { sessionId: "A" });
  h.remote("api-session/added", { sessionId: "B" });
  h.remote("api-session/removed", "B");
  assert.equal(h.currentId, "A");
  assert.deepEqual(h.render().sessions, [{ sessionId: "A" }]);
  h.remote("api-session/removed", "A");
  assert.equal(h.currentId, null);
  assert.deepEqual(h.render().sessions, []);
});

test("A→B→A 后旧翻页响应和旧错误不影响新会话视图", async () => {
  for (const fails of [false, true]) {
    const h = streamHarness();
    await h.connect();
    const pending = h.render().loadOlderHistory();
    assert.equal(h.anchors, 0);
    await h.connect("B");
    await h.connect("A", "A-new");
    if (fails) h.pages[0].reject(new Error("过期错误"));
    else h.pages[0].resolve({ records: [record(1)], hasMore: false });
    await pending;
    assert.deepEqual(
      h.render().eventsRef.current.map((event) => event.seq),
      [10],
    );
    assert.equal(h.render().historyHasMore, true);
    assert.equal(h.anchors, 0);
    assert.deepEqual(h.errors, []);
  }
});

test("重连快照使旧翻页失效，旧 finally 不解除新请求的忙碌状态", async () => {
  const h = streamHarness();
  await h.connect();
  const old = h.render().loadOlderHistory();
  h.snapshot("A", 20);
  const fresh = h.render().loadOlderHistory();
  h.pages[0].resolve({ records: [record(1)], hasMore: false });
  await old;
  assert.equal(h.render().loadingOlderHistory, true);
  assert.deepEqual(
    h.render().eventsRef.current.map((event) => event.seq),
    [20],
  );
  h.pages[1].resolve({ records: [record(11)], hasMore: false });
  await fresh;
  assert.deepEqual(
    h.render().eventsRef.current.map((event) => event.seq),
    [11, 20],
  );
  assert.equal(h.render().loadingOlderHistory, false);
  assert.equal(h.anchors, 1);
});

test("翻页阻止同帧重复提交，只有有效前插才记录滚动锚点", async () => {
  const h = streamHarness();
  await h.connect();
  const api = h.render();
  const first = api.loadOlderHistory();
  await api.loadOlderHistory();
  assert.equal(h.pages.length, 1);
  h.emit("A", { type: "event", event: record(11).event });
  assert.equal(h.anchors, 0);
  h.pages[0].resolve({ records: [record(1)], hasMore: false });
  await first;
  assert.equal(h.anchors, 1);
  assert.deepEqual(
    h.render().eventsRef.current.map((event) => event.seq),
    [1, 10, 11],
  );
});

test("翻页失败或空页不留下滚动锚点，失败后可以重试", async () => {
  const h = streamHarness();
  await h.connect();
  const pending = h.render().loadOlderHistory();
  h.pages[0].reject(new Error("翻页失败"));
  await pending;
  assert.equal(h.render().loadingOlderHistory, false);
  assert.deepEqual(h.errors, ["翻页失败"]);
  const retry = h.render().loadOlderHistory();
  h.pages[1].resolve({ records: [], hasMore: false });
  await retry;
  assert.equal(h.anchors, 0);
  assert.equal(h.render().historyHasMore, false);
});

test("打开会话流失败结束加载并显示错误，切走后的失败不污染新会话", async () => {
  const h = streamHarness();
  h.select("A");
  assert.equal(h.render().loadingHistory, true);
  h.opens[0].reject(new Error("无法订阅"));
  await tick();
  assert.equal(h.render().loadingHistory, false);
  assert.match(h.errors[0], /无法订阅/);
  h.select("B");
  const old = h.opens.at(-1);
  await h.connect("C");
  old.reject(new Error("旧会话打开失败"));
  await tick();
  assert.equal(h.errors.length, 1);
  assert.equal(h.render().loadingHistory, false);
});

test("会话流错误和提前结束解除初始加载，返回空白页同样复位", async () => {
  for (const type of ["stream/error", "stream/end"]) {
    const h = streamHarness();
    h.select("A");
    h.opens[0].resolve("A");
    await tick();
    h.emit("A", { type, error: { message: "数据连接结束" } });
    assert.equal(h.render().loadingHistory, false);
    assert.deepEqual(h.errors, ["数据连接结束"]);
    h.select("B");
    assert.equal(h.render().loadingHistory, true);
    h.select(null);
    assert.equal(h.render().loadingHistory, false);
    h.opens.at(-1).resolve("late-B");
    await tick();
    assert.ok(h.cancelled.includes("late-B"));
  }
});

test("队列图片进入对话后复用同一附件，跨会话不复用且忽略迟到回执", async (t) => {
  const h = hookHarness();
  const calls = [];
  const { useMessageImage } = loadTs("src/renderer/src/native/images.tsx", {
    react: h.react,
    "./rpc": {
      rpc(endpoint, { request }) {
        assert.equal(endpoint, "session/attachment");
        const pending = deferred();
        calls.push({ request, ...pending });
        return pending.promise;
      },
    },
  });
  const attachment = { attachmentId: "pic", mediaType: "image/png", bytes: 1, width: 1, height: 1 };
  const render = (session) => h.render(() => useMessageImage({ attachment }, session));
  render("A");
  h.commit();
  assert.deepEqual(calls[0].request, { sessionId: "A", attachment });
  calls[0].resolve({ data: "YQ==", attachment });
  await tick();
  const url = render("A").src;
  assert.ok(url);
  t.after(() => URL.revokeObjectURL(url));
  h.unmount();
  assert.equal(render("B").src, null);
  h.commit();
  assert.equal(render("A").src, url);
  h.commit();
  calls[1].reject(new Error("已离开会话"));
  await tick();
  assert.deepEqual(render("A"), { src: url, error: false });
  assert.equal(calls.length, 2);
});

test("重连按引擎生成的压实记录恢复输出，跳号后重新获取基线", async () => {
  const { AssistantStreamAccumulator } = require("@deepseek-ai/dsh-llm/assistant-stream");
  const acc = new AssistantStreamAccumulator();
  for (const [index, text] of ["思考", "答", "案"].entries()) {
    acc.push({ time: 20 + index, chunk: {
      type: index ? "text-delta" : "reasoning-delta", index: index ? 1 : 0, text,
    } });
  }
  const h = streamHarness();
  await h.connect();
  h.emit("A", {
    type: "snapshot", cursor: 10, records: [], hasMore: false,
    assistantStream: { revision: 3, activeAttempt: { stream: acc.snapshot() } },
  });
  assert.equal(h.render().liveReasoning, "思考");
  assert.equal(h.render().draft, "答案");
  h.emit("A", { type: "assistant-stream", frame: {
    type: "chunk", revision: 5, chunk: { type: "text-delta", index: 1, text: "不应拼接" },
  } });
  assert.equal(h.render().draft, "");
  assert.equal(h.opens.length, 2);
  assert.deepEqual(h.cancelled, ["A"]);
  h.opens[1].resolve("new");
  await tick();
  h.snapshot("new", 12);
  assert.equal(h.render().loadingHistory, false);
});

test("重连以引擎收件箱为准，排队、插话、回显和翻页使用同一快照", async () => {
  const h = streamHarness();
  await h.connect();
  const message = (id) => ({
    id, source: { kind: "user", rpcId: id }, content: [{ type: "text", text: id }],
  });
  const splice = (seq, start, removedCount, ...inserted) => ({
    type: "event",
    event: { seq, type: "agent/inbox/spliced", data: { target: "next-turn", start, removedCount, inserted } },
  });
  const ids = () => h.render().queue.map((item) => item.id);
  const inbox = {
    "next-turn": [{ id: "plugin", source: { kind: "plugin" } }, message("old"), message("new")],
    "next-step": [message("steer")],
  };
  const records = [splice(10, 2, 0, message("new"))];
  const snapshot = (value) => h.emit("A", {
    type: "snapshot", records, cursor: 10, hasMore: true,
    projections: { asOfSeq: 10, values: { inbox: value } },
  });
  h.render().pushEcho({ rpcId: "old" });
  snapshot(inbox);
  assert.deepEqual(ids(), ["old", "new", "steer"]);
  assert.deepEqual(h.render().echoes, []);
  const page = h.render().loadOlderHistory();
  h.emit("A", splice(11, 1, 1, message("edited")));
  h.pages[0].resolve({ records: [splice(2, 0, 0, message("old"))], hasMore: false });
  await page;
  assert.deepEqual(ids(), ["edited", "new", "steer"]);
  assert.equal(inbox["next-turn"][1].id, "old");
  snapshot({ "next-turn": [], "next-step": [] });
  assert.deepEqual(ids(), []);
  snapshot({ "next-turn": [] });
  assert.deepEqual(ids(), ["new"]);
  snapshot(inbox);
  await h.connect("B");
  assert.deepEqual(ids(), []);
});

test("任务清单用完整投影开场，实时整表替换，翻页与过期会话不能覆盖它", async () => {
  const h = streamHarness();
  await h.connect();
  const first = [{ content: "准备", status: "pending" }];
  const next = [{ content: "完成", status: "completed" }];
  const snapshot = (todos) => h.emit("A", {
    type: "snapshot", cursor: 10, records: [record(10)], hasMore: true,
    projections: { asOfSeq: 10, values: { todos } },
  });
  snapshot(first);
  assert.deepEqual(h.render().todos, first);
  const loading = h.render().loadOlderHistory();
  const write = { type: "event", event: { seq: 11, type: "todo/write", data: { todos: next } } };
  h.emit("A", write);
  h.pages[0].resolve({ records: [record(1)], hasMore: false });
  await loading;
  assert.deepEqual(h.render().todos, next);
  h.emit("A", record(12));
  assert.equal(h.render().todos, null);
  h.emit("A", { type: "snapshot", cursor: 11, records: [write], hasMore: false });
  assert.deepEqual(h.render().todos, next);
  h.emit("A", { type: "snapshot", cursor: 11, records: [write], projections: { values: { todos: null } } });
  assert.equal(h.render().todos, null);
  snapshot(first);
  await h.connect("B");
  h.emit("A", write);
  assert.equal(h.render().todos, null);
});

test("会话置顶接受引擎的完整基线、变更和替换，失败不改状态", async (t) => {
  const calls = [];
  const h = streamHarness(async (endpoint, { request }) => {
    calls.push([endpoint, request.sessionId]);
    if (request.sessionId === "bad") throw new Error("offline");
  });
  const previous = Object.getOwnPropertyDescriptor(global, "localStorage");
  Object.defineProperty(global, "localStorage", { value: { getItem: () => null }, configurable: true });
  t.after(() => previous ? Object.defineProperty(global, "localStorage", previous) : delete global.localStorage);
  await h.connect();
  const baseline = { items: [], archivedSessionIds: [], pinnedSessionIds: ["A"] };
  h.workspace({ type: "baseline", value: baseline });
  assert.deepEqual(h.render().pinnedSessionIds, ["A"]);
  h.render().toggleSessionPin("A");
  h.workspace({ type: "pinned", pinnedSessionIds: [] });
  h.render().toggleSessionPin("A");
  assert.deepEqual(calls, [["workspace/unpinSession", "A"], ["workspace/pinSession", "A"]]);
  h.workspace({ type: "replace", value: { ...baseline, pinnedSessionIds: ["B"] } });
  h.render().toggleSessionPin("bad");
  await tick();
  assert.deepEqual(h.render().pinnedSessionIds, ["B"]);
  assert.deepEqual(h.errors, ["offline"]);
});

const MIB = 1024 * 1024;

test("图片限制常量与中英文总大小提示文案一致", () => {
  const { images } = loadRealImagesConstants();
  assert.equal(images.MAX_IMAGES_PER_MESSAGE, 20);
  assert.equal(images.MAX_IMAGE_BYTES, 20 * MIB);
  assert.equal(images.MAX_TOTAL_IMAGE_BYTES, 200 * MIB);

  const enComposer = loadTs("src/renderer/src/i18n/locales/en-US/composer.ts").composer;
  assert.equal(
    enComposer.imagesTotalTooLarge,
    "Total image size per message cannot exceed {limit}MB",
  );
});

test("空白页与会话内添加图片均校验单条消息 200MiB 总大小上限", () => {
  for (const sessionId of [null, "A"]) {
    const exact = draftHarness(sessionId);
    const tenMax = Array.from({ length: 10 }, (_, i) =>
      mockImageFile(`ok-${i}.png`, 20 * MIB),
    );
    exact.render().handleAddImages(tenMax);
    assert.equal(exact.render().draftImages.length, 10);
    assert.deepEqual(exact.errors, []);

    const over = draftHarness(sessionId);
    const elevenMax = Array.from({ length: 11 }, (_, i) =>
      mockImageFile(`over-${i}.png`, 20 * MIB),
    );
    over.render().handleAddImages(elevenMax);
    assert.equal(over.render().draftImages.length, 0);
    assert.deepEqual(over.errors, ["单条消息图片总大小不能超过 200MB"]);
  }
});

test("分批添加超过总大小时整批拒绝并保留已有图片，删除释放额度且跨会话隔离", () => {
  const h = draftHarness("A");
  const initial = Array.from({ length: 9 }, (_, i) =>
    mockImageFile(`init-${i}.png`, 20 * MIB),
  );
  h.render().handleAddImages(initial);
  const keptIds = h.render().draftImages.map((img) => img.id);
  assert.equal(keptIds.length, 9);

  // 再一次性加 15 MiB + 10 MiB = 25 MiB，合计 205 MiB > 200 MiB，应整批拒绝
  h.render().handleAddImages([
    mockImageFile("batch-1.png", 15 * MIB),
    mockImageFile("batch-2.png", 10 * MIB),
  ]);
  assert.deepEqual(
    h.render().draftImages.map((img) => img.id),
    keptIds,
  );
  assert.deepEqual(h.errors, ["单条消息图片总大小不能超过 200MB"]);

  // 删掉 1 张 20 MiB 后剩 160 MiB，再加 25 MiB 合计 185 MiB 应成功
  h.render().handleRemoveDraftImage(keptIds[0]);
  h.render().handleAddImages([
    mockImageFile("batch-1.png", 15 * MIB),
    mockImageFile("batch-2.png", 10 * MIB),
  ]);
  assert.equal(h.render().draftImages.length, 10);

  // 再加 15 MiB 达到正好 200 MiB 后，不影响会话 B 和空白页独立添加图片
  h.render().handleAddImages([mockImageFile("fill.png", 15 * MIB)]);
  assert.equal(h.render().draftImages.length, 11);
  assert.equal(h.errors.length, 1);

  h.select("B");
  h.render().handleAddImages([mockImageFile("b-img.png", 20 * MIB)]);
  assert.equal(h.render().draftImages.length, 1);

  h.select(null);
  h.render().handleAddImages([mockImageFile("empty-img.png", 20 * MIB)]);
  assert.equal(h.render().draftImages.length, 1);
  assert.equal(h.errors.length, 1);
});
