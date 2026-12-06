/**
 * The login dialog (src/views/loginView.js) builds one tab per LoginMethod from the
 * method's `form` description. These tests use small fake LoginMethods, which also shows
 * that the dialog works with any method, without changes to the view.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { LoginMethod } from "../src/login/loginMethod.js";
import {
  LOGIN_DIALOG_TITLE,
  createLoginView,
  nextTabIndex,
} from "../src/views/loginView.js";

const flush = () => new Promise((resolveFlush) => setTimeout(resolveFlush, 0));

// openDialog() attaches each dialog to document.body. Remove them between tests so a
// previous test's inputs (same ids) cannot shadow the current dialog's.
afterEach(() => document.body.replaceChildren());

/** A login method made from a form description and a login function, for tests. */
class FakeLoginMethod extends LoginMethod {
  /**
   * @param {{id: string, form: object, login?: Function}} options
   */
  constructor({ id, form, login = vi.fn(async () => ({})) }) {
    super();
    this.fakeId = id;
    this.fakeForm = form;
    this.login = login;
  }

  /** @returns {string} */
  get id() {
    return this.fakeId;
  }

  /** @returns {object} */
  get form() {
    return this.fakeForm;
  }
}

/** A method like OAuthLogin: one field, and a login that leaves the page. */
const redirectMethod = (login) =>
  new FakeLoginMethod({
    id: "redirect",
    login,
    form: {
      tabLabel: "Bluesky",
      fields: [{ name: "handle", label: "Bluesky handle" }],
      submitLabel: "Log in with Bluesky",
      submittingMessage: "Taking you to Bluesky…",
      failurePrefix: "Could not start the Bluesky login",
      leavesPage: true,
    },
  });

/** A method like AppPasswordLogin: two fields, and a login that stays on the page. */
const passwordMethod = (login) =>
  new FakeLoginMethod({
    id: "password",
    login,
    form: {
      tabLabel: "App password",
      fields: [
        { name: "handle", label: "Bluesky handle" },
        {
          name: "password",
          label: "App password",
          type: "password",
          hint: "Never use your main password.",
        },
      ],
      submitLabel: "Log in",
      submittingMessage: "Logging in…",
      failurePrefix: "Login failed",
      leavesPage: false,
    },
  });

/**
 * Fill in and submit one method's form.
 * @param {HTMLElement} dialog
 * @param {string} methodId
 * @param {Record<string, string>} values by field name
 */
async function submit(dialog, methodId, values) {
  const form = dialog.querySelector(`form[data-login-method="${methodId}"]`);
  for (const [name, value] of Object.entries(values))
    form.elements[name].value = value;
  form.dispatchEvent(new Event("submit", { cancelable: true }));
  await flush();
  return form;
}

describe("loginView field hint links (#3)", () => {
  /**
   * A one-field method whose field has a hint link to `href`.
   * @param {string} href - the link's address
   * @returns {FakeLoginMethod} - the method
   */
  const methodWithLink = (href) =>
    new FakeLoginMethod({
      id: "linked",
      form: {
        tabLabel: "App password",
        fields: [
          {
            name: "password",
            label: "App password",
            type: "password",
            hint: "Never use your main password.",
            hintLink: { href, text: "Open app password settings" },
          },
        ],
        submitLabel: "Log in",
        submittingMessage: "Logging in…",
        failurePrefix: "Login failed",
        leavesPage: false,
      },
    });

  it("shows the link after the hint, opening in a new tab", () => {
    const view = createLoginView({
      methods: [methodWithLink("https://bsky.app/settings/app-passwords")],
    });
    view.open();
    const hint = view.element.querySelector("#login-linked-password-hint");
    const link = hint.querySelector("a");
    expect(hint.textContent).toBe(
      "Never use your main password. Open app password settings",
    );
    expect(link.getAttribute("href")).toBe(
      "https://bsky.app/settings/app-passwords",
    );
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
  });

  it("drops a link that is not http(s)", () => {
    const view = createLoginView({
      methods: [methodWithLink("javascript:alert(1)")],
    });
    view.open();
    const hint = view.element.querySelector("#login-linked-password-hint");
    expect(hint.querySelector("a")).toBeNull();
    expect(hint.textContent).toBe("Never use your main password.");
  });
});

describe("loginView with one method (no tabs)", () => {
  it("needs at least one login method", () => {
    expect(() => createLoginView({ methods: [] })).toThrow(TypeError);
  });

  it("shows the reason it was opened for", () => {
    const view = createLoginView({ methods: [passwordMethod()] });
    view.open({ reason: "Log in to subscribe to this event." });
    expect(view.element.querySelector("#login-reason").textContent).toBe(
      "Log in to subscribe to this event.",
    );
    view.open();
    expect(view.element.querySelector("#login-reason")).toBeNull();
  });

  it("never shows stray text such as 'undefined' when there is no reason", () => {
    const view = createLoginView({ methods: [passwordMethod()] });
    for (const request of [
      undefined,
      {},
      { reason: "" },
      { reason: "   " },
      { reason: 42 },
    ]) {
      view.open(request);
      expect(view.element.querySelector("#login-reason")).toBeNull();
      expect(view.element.textContent).not.toMatch(/undefined|null|false|42/);
      // Only element children: the title, then the form (no tab list for one method).
      const childNodes = [...view.element.childNodes];
      expect(
        childNodes.every((node) => node.nodeType === Node.ELEMENT_NODE),
      ).toBe(true);
      expect(childNodes.map((node) => node.tagName)).toEqual(["H2", "FORM"]);
    }
  });

  it("trims the reason before showing it", () => {
    const view = createLoginView({ methods: [passwordMethod()] });
    view.open({ reason: "  Log in to see your subscriptions.  " });
    expect(view.element.querySelector("#login-reason").textContent).toBe(
      "Log in to see your subscriptions.",
    );
  });

  it("renders the method's fields with labels, types and hints", () => {
    const view = createLoginView({ methods: [passwordMethod()] });
    view.open();
    expect(view.element.querySelector("h2").textContent).toBe(
      LOGIN_DIALOG_TITLE,
    );
    const password = view.element.querySelector("#login-password-password");
    expect(password.type).toBe("password");
    expect(
      view.element.querySelector("label[for=login-password-password]")
        .textContent,
    ).toBe("App password");
    expect(password.getAttribute("aria-describedby")).toBe(
      "login-password-password-hint",
    );
  });

  it("shows a method's notice above its fields (the app password's dev-login note)", () => {
    const method = passwordMethod();
    const noticeForm = { ...method.form, notice: "Dev login: temporary." };
    const noticeMethod = new FakeLoginMethod({
      id: "password",
      form: noticeForm,
    });
    const view = createLoginView({ methods: [noticeMethod] });
    view.open();
    const notice = view.element.querySelector("form [role=note]");
    expect(notice.textContent).toBe("Dev login: temporary.");
    expect(notice.nextElementSibling.querySelector("input")).not.toBeNull();
  });

  it("shows no notice for a method without one", () => {
    const view = createLoginView({ methods: [passwordMethod()] });
    view.open();
    expect(view.element.querySelector("[role=note]")).toBeNull();
  });

  it("passes the typed values to method.login and the route to return to", async () => {
    const login = vi.fn(async () => ({}));
    const view = createLoginView({
      methods: [passwordMethod(login)],
      getReturnTo: () => "#/subscriptions",
    });
    view.open();
    await submit(view.element, "password", {
      handle: "alice.test",
      password: "pw",
    });
    expect(login).toHaveBeenCalledWith(
      { handle: "alice.test", password: "pw" },
      { returnTo: "#/subscriptions" },
    );
  });

  it("runs the global, then the per-open callback after a successful login", async () => {
    const order = [];
    const view = createLoginView({
      methods: [passwordMethod()],
      onLoggedIn: async () => order.push("global"),
    });
    view.open({ onLoggedIn: () => order.push("this open") });
    await submit(view.element, "password", { handle: "a", password: "b" });
    expect(order).toEqual(["global", "this open"]);
  });

  it("does not run callbacks when login fails, and shows the method's error", async () => {
    const onLoggedIn = vi.fn();
    const afterThis = vi.fn();
    const view = createLoginView({
      methods: [
        passwordMethod(
          vi.fn(async () => {
            throw new Error("Invalid password");
          }),
        ),
      ],
      onLoggedIn,
    });
    view.open({ onLoggedIn: afterThis });
    const form = await submit(view.element, "password", {
      handle: "a",
      password: "b",
    });
    const status = form.querySelector(".form-status");
    expect(status.textContent).toBe("Login failed: Invalid password");
    expect(status.getAttribute("role")).toBe("alert");
    expect(onLoggedIn).not.toHaveBeenCalled();
    expect(afterThis).not.toHaveBeenCalled();
    expect(form.querySelector("button[type=submit]").disabled).toBe(false);
  });

  it("forgets a previous open's callback when reopened", async () => {
    const firstCallback = vi.fn();
    const view = createLoginView({ methods: [passwordMethod()] });
    view.open({ onLoggedIn: firstCallback });
    view.open(); // e.g. cancelled, then opened from the header
    await submit(view.element, "password", { handle: "a", password: "b" });
    expect(firstCallback).not.toHaveBeenCalled();
  });
});

describe("loginView with several methods (tabs)", () => {
  /** Open a dialog offering both kinds of method, redirect first. */
  function openWithTabs({ redirectLogin, passwordLogin } = {}) {
    const view = createLoginView({
      methods: [redirectMethod(redirectLogin), passwordMethod(passwordLogin)],
    });
    view.open();
    document.body.replaceChildren(view.element);
    const tabs = [...view.element.querySelectorAll("[role=tab]")];
    const panels = [...view.element.querySelectorAll("[role=tabpanel]")];
    return { view, tabs, panels };
  }

  it("makes one tab per method, the first selected", () => {
    const { tabs, panels } = openWithTabs();
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      "Bluesky",
      "App password",
    ]);
    expect(tabs.map((tab) => tab.getAttribute("aria-selected"))).toEqual([
      "true",
      "false",
    ]);
    expect(panels.map((panel) => panel.hidden)).toEqual([false, true]);
    expect(panels[0].querySelector("button[type=submit]").textContent).toBe(
      "Log in with Bluesky",
    );
  });

  it("switches forms when another tab is clicked", () => {
    const { tabs, panels } = openWithTabs();
    tabs[1].click();
    expect(panels.map((panel) => panel.hidden)).toEqual([true, false]);
    expect(tabs[1].tabIndex).toBe(0);
    expect(tabs[0].tabIndex).toBe(-1);
  });

  it("moves between tabs with the arrow keys", () => {
    const { tabs, panels } = openWithTabs();
    tabs[0].focus();
    tabs[0].dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
    );
    expect(document.activeElement).toBe(tabs[1]);
    expect(panels[1].hidden).toBe(false);
  });

  it("keeps the dialog busy for a method that leaves the page", async () => {
    const redirectLogin = vi.fn(async () => ({}));
    const { view } = openWithTabs({ redirectLogin });
    const form = await submit(view.element, "redirect", {
      handle: "alice.test",
    });
    expect(redirectLogin).toHaveBeenCalledWith(
      { handle: "alice.test" },
      expect.any(Object),
    );
    expect(form.querySelector(".form-status").textContent).toBe(
      "Taking you to Bluesky…",
    );
    expect(form.querySelector("button[type=submit]").disabled).toBe(true);
  });

  it("shows why a method that leaves the page could not start, and allows a retry", async () => {
    const { view } = openWithTabs({
      redirectLogin: vi.fn(async () => {
        throw new Error("Unable to resolve handle");
      }),
    });
    const form = await submit(view.element, "redirect", {
      handle: "nobody.test",
    });
    const status = form.querySelector(".form-status");
    expect(status.getAttribute("role")).toBe("alert");
    expect(status.textContent).toBe(
      "Could not start the Bluesky login: Unable to resolve handle",
    );
    expect(form.querySelector("button[type=submit]").disabled).toBe(false);
  });

  it("nextTabIndex wraps around and supports Home / End", () => {
    expect(nextTabIndex("ArrowRight", 1, 2)).toBe(0);
    expect(nextTabIndex("ArrowLeft", 0, 2)).toBe(1);
    expect(nextTabIndex("Home", 1, 2)).toBe(0);
    expect(nextTabIndex("End", 0, 2)).toBe(1);
    expect(nextTabIndex("Enter", 0, 2)).toBeNull();
  });
});
