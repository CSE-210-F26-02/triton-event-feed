/**
 * subscriptions/notificationPresenter.js: toasts, system notifications (only while the
 * tab is hidden and permission was granted) and asking permission once per browser.
 */
import { describe, expect, it, vi } from "vitest";
import {
  NOTIFICATION_PERMISSION_ASKED_KEY,
  SYSTEM_NOTIFICATION_TAG_PREFIX,
  SYSTEM_NOTIFICATION_TITLE,
  createNotificationPresenter,
} from "../src/subscriptions/notificationPresenter.js";
import { PRODUCT_NAME } from "../src/productName.js";
import { memoryStorage } from "./helpers.js";

const NOTIFICATION = Object.freeze({ id: 12, message: "Room changed" });

/**
 * A fake Notification class.
 * @param {string} permission - Notification.permission
 * @returns {import('vitest').Mock} - the class, with permission and requestPermission
 */
const fakeNotificationClass = (permission) =>
  Object.assign(vi.fn(), {
    permission,
    requestPermission: vi.fn(async () => "granted"),
  });

/**
 * A presenter with fakes.
 * @param {{permission?: string, hidden?: boolean}} [options] - the fakes' state
 * @returns {object} - the presenter and its fakes
 */
function setup({ permission = "granted", hidden = true } = {}) {
  const toast = vi.fn();
  const NotificationImplementation = fakeNotificationClass(permission);
  const storage = memoryStorage();
  const presenter = createNotificationPresenter({
    toast,
    NotificationImplementation,
    storage,
    isPageHidden: () => hidden,
  });
  return { presenter, toast, NotificationImplementation, storage };
}

describe("createNotificationPresenter: show", () => {
  it("toasts, and shows a system notification while hidden and allowed", () => {
    const { presenter, toast, NotificationImplementation } = setup();
    presenter.show(NOTIFICATION);
    expect(toast).toHaveBeenCalledWith("Room changed");
    expect(NotificationImplementation).toHaveBeenCalledWith(PRODUCT_NAME, {
      body: "Room changed",
      tag: "cm-12",
    });
    expect(SYSTEM_NOTIFICATION_TITLE).toBe(PRODUCT_NAME);
    expect(SYSTEM_NOTIFICATION_TAG_PREFIX).toBe("cm-");
  });

  it("only toasts while the tab is visible", () => {
    const { presenter, toast, NotificationImplementation } = setup({
      hidden: false,
    });
    presenter.show(NOTIFICATION);
    expect(toast).toHaveBeenCalledOnce();
    expect(NotificationImplementation).not.toHaveBeenCalled();
  });

  it.each(["default", "denied"])(
    "only toasts when permission is %s",
    (permission) => {
      const { presenter, NotificationImplementation } = setup({ permission });
      presenter.show(NOTIFICATION);
      expect(NotificationImplementation).not.toHaveBeenCalled();
    },
  );

  it("survives a platform that refuses notifications from the page", () => {
    const { presenter, NotificationImplementation, toast } = setup();
    NotificationImplementation.mockImplementation(() => {
      throw new TypeError("Illegal constructor");
    });
    expect(() => presenter.show(NOTIFICATION)).not.toThrow();
    expect(toast).toHaveBeenCalledOnce();
  });

  it("works without Notification support, reading the page's visibility", () => {
    const toast = vi.fn();
    const presenter = createNotificationPresenter({ toast });
    expect(() => presenter.show(NOTIFICATION)).not.toThrow();
    expect(toast).toHaveBeenCalledWith("Room changed");
  });

  it.each([[{ toast: "toast" }], [{ isPageHidden: true }]])(
    "refuses options that are not functions (%j)",
    (options) => {
      expect(() => createNotificationPresenter(options)).toThrow(TypeError);
    },
  );
});

describe("createNotificationPresenter: askPermissionOnce", () => {
  it("asks once per browser, remembered under the old key", async () => {
    const { presenter, NotificationImplementation, storage } = setup({
      permission: "default",
    });
    await presenter.askPermissionOnce();
    await presenter.askPermissionOnce();
    expect(NotificationImplementation.requestPermission).toHaveBeenCalledOnce();
    expect(NOTIFICATION_PERMISSION_ASKED_KEY).toBe("cm:notify-asked");
    expect(storage.getItem("cm:notify-asked")).toBe("1");
  });

  it("does not ask once the user answered", async () => {
    const { presenter, NotificationImplementation } = setup({
      permission: "denied",
    });
    await presenter.askPermissionOnce();
    expect(NotificationImplementation.requestPermission).not.toHaveBeenCalled();
  });

  it("survives a browser that refuses to ask, or no Notification support", async () => {
    const { presenter, NotificationImplementation } = setup({
      permission: "default",
    });
    NotificationImplementation.requestPermission.mockRejectedValue(
      new Error("not allowed"),
    );
    await expect(presenter.askPermissionOnce()).resolves.toBeUndefined();
    await expect(
      createNotificationPresenter().askPermissionOnce(),
    ).resolves.toBeUndefined();
  });
});
