import { supportStaffActivityLabel, supportTaskAttachmentPath, verifiedSupportTaskAttachments, downloadSupportTaskAttachment, supportDateLabel } from "./support-activity-ui.js";
import { parseSupportWorkspaceRoute, supportWorkspaceHash } from "./support-workspace-navigation.js";
import "./support-staff-ui.css";
import "./support-assignee-ui.css";
import { renderSupportAssigneeDashboard, renderSupportAssigneeReports, patchSupportAssigneeTime } from "./support-assignee-ui.js";
import { requestSupportApiResponse, withSupportPersonalReadDeadline, supportApiFallbackRouteKey, supportWorkspaceRefreshFeedback, canReplaceSupportActionAlert } from "./support-api-request.js";
import { createSupportTimerDisplayClock, formatSupportTimerSeconds } from "./support-timer-display.js";
import { createSupportMessagingController, renderSupportMessaging } from "./support-messaging-ui.js";
import { isSupportPortalHost, isVerifiedLoopbackSupportHost } from "./support-host.js";
import { createSupportOfflineSpeechCapture } from "./support-speech-ui.js";
import { createSupportPlatformInstallController, renderSupportPlatformControls, downloadSupportPlatformPackage, saveSupportDownload } from "./support-platforms-ui.js";
import { createSupportCommandController, createSupportSpeechCapture, renderSupportCommands } from "./support-command-ui.js";
import { createSupportReportsController, renderSupportReports } from "./support-reports-ui.js";
import { createSupportOperationsController, renderSupportAssignmentDialog, renderSupportTime, patchSupportTimeReadView, supportTimeNeedsRefresh, createSupportTaskStatusController, renderSupportTaskStatusDialog, renderSupportTaskStatusRecovery } from "./support-operations-ui.js";
import { renderSupportAdminDashboard, renderSupportClientDashboard, renderSupportSidebar, icon, supportTaskAssignmentAction, renderSupportTaskAssignmentAction, renderSupportAdminTaskResults, supportTaskStatusAction, renderSupportTaskStatusAction } from "./support-dashboard-ui.js";
import { supportWorkspaceAccess, supportTabFor, loadSupportWorkspaceOverview, loadSupportPersonalCatalog, createSupportPersonalTotalsCoordinator, mergeSupportPersonalTotals, ownTaskTime, supportPersonalTimeMessage, renderSupportMyTasks, supportMyTaskCatalog, supportMyTasksNotice, supportTaskCatalogActionable, renderSupportDevPulseNavigation, supportDevPulseMenuState } from "./support-staff-ui.js";
import { createSupportApplicationsController, renderSupportApplications } from "./support-applications-ui.js";
import { createSupportInternalController, renderSupportInternalTask } from "./support-internal-ui.js";
import { createClientIntakeController } from "./support-client-intake.js";
import { createSupportSessionGate, createSupportBrowserStorage } from "./support-session-gate.js";
const isDedicatedSupportHost = isSupportPortalHost(window.location.hostname, document);
if (isDedicatedSupportHost) {
  document.documentElement.classList.add("support-host");
}
if (isVerifiedLoopbackSupportHost(window.location.hostname, document)) document.title = "ABiT Support — DEV";

const rawGoogleClientId = import.meta.env.VITE_GOOGLE_CLIENT_ID?.trim() || "";
const isPlaceholderGoogleId =
  !rawGoogleClientId ||
  rawGoogleClientId === "your-google-client-id.apps.googleusercontent.com" ||
  !rawGoogleClientId.endsWith(".apps.googleusercontent.com");
const googleClientId = isPlaceholderGoogleId ? "" : rawGoogleClientId;
const gaMeasurementId = import.meta.env.VITE_GA_MEASUREMENT_ID?.trim() || "";
const configuredApiBaseUrl = import.meta.env.VITE_API_BASE_URL?.trim().replace(/\/$/, "") || "";
const apiBaseUrl = configuredApiBaseUrl;
const authStorageKey = "abit-auth-user";
const browserStorage = createSupportBrowserStorage({ getStorage: () => window.localStorage });
const phpApiFallbackRoutes = new Map([
  ["/api/health", "/api/health.php"],
  ["/api/register", "/api/register.php"],
  ["/api/signin", "/api/signin.php"],
  ["/api/social-auth", "/api/social-auth.php"],
  ["/api/support/overview", "/api/support-overview.php"],
  ["/api/support/signup", "/api/support-signup.php"],
  ["/api/support/forgot-password", "/api/support-forgot-password.php"],
  ["/api/support/tickets", "/api/support-ticket.php"],
]);

const readStoredAuthUser = () => {
  try {
    const user = JSON.parse(browserStorage.getItem(authStorageKey) || "null");
    if (user !== null && (typeof user !== "object" || Array.isArray(user))) {
      browserStorage.removeItem(authStorageKey); return null;
    }
    return user;
  } catch {
    browserStorage.removeItem(authStorageKey);
    return null;
  }
};

const getStoredAuthToken = () => {
  const token = readStoredAuthUser()?.sessionToken;
  return typeof token === "string" ? token : "";
};

const parseApiResponse = async (response) => {
  const contentType = response.headers.get("content-type") || "";
  const rawBody = await response.text().catch(() => "");
  let data = {};

  if (contentType.includes("application/json") || rawBody.trim().startsWith("{")) {
    try {
      data = rawBody ? JSON.parse(rawBody) : {};
    } catch {
      data = {};
    }
  }

  return { data, rawBody };
};

const shouldTryPhpApiFallback = (path, response, rawBody, method = "GET") => {
  if (configuredApiBaseUrl || !import.meta.env.PROD || response.status !== 404) {
    return false;
  }

  if (!phpApiFallbackRoutes.has(supportApiFallbackRouteKey(path, method))) {
    return false;
  }

  return !rawBody.trim().startsWith("{");
};

const apiJsonRequest = async (path, { method = "GET", payload = null, auth = false, withResponseMeta = false, allowPhpFallback = true, sessionToken, signal } = {}) => {
  const headers = { "Content-Type": "application/json" };
  if (auth) {
    const token = sessionToken ?? getStoredAuthToken();
    if (!token) {
      throw new Error("Please sign in to continue.");
    }
    headers.Authorization = `Bearer ${token}`;
  }

  const requestOptions = {
    method,
    headers,
    ...(signal ? { signal } : {}),
    ...(payload ? { body: JSON.stringify(payload) } : {}),
  };

  return withSupportPersonalReadDeadline(path, requestOptions, async readOptions => {
    let response = await requestSupportApiResponse(path, readOptions, { baseUrl: apiBaseUrl });
    let { data, rawBody } = await parseApiResponse(response);
    if (allowPhpFallback && shouldTryPhpApiFallback(path, response, rawBody, method)) {
      const fallbackPath = phpApiFallbackRoutes.get(supportApiFallbackRouteKey(path, method));
      response = await requestSupportApiResponse(fallbackPath, readOptions, { baseUrl: apiBaseUrl });
      ({ data, rawBody } = await parseApiResponse(response));
    }

    const trimmedBody = rawBody.trim();
    if (response.ok && trimmedBody && !trimmedBody.startsWith("{") && !trimmedBody.startsWith("[")) {
      throw new Error("Account server returned an invalid response.");
    }

    if (!response.ok) {
      const rawError = typeof data.error === "string" ? data.error : "";
      const message = /frappe\.exceptions\.PermissionError|frappe\.exceptions\.AuthenticationError/i.test(rawError)
        ? "ERPNext refused the support account permission check. Please use your exact ERPNext username or ask your administrator to verify your Support Portal access."
        : rawError ||
          (response.status === 429
            ? "Too many sign-in attempts. Please try again after the ERPNext rate limit expires."
            : response.status >= 500
              ? "Temporary support service error (HTTP " + response.status + "). Please retry."
              : "Request was rejected (HTTP " + response.status + ").");
      const error = new Error(message);
      error.status = response.status;
      if ((response.status === 409 && data.code === "SUPPORT_ROLE_CHANGED") ||
          (response.status === 503 && data.code === "SUPPORT_IDENTITY_VERIFICATION_UNAVAILABLE")) error.code = data.code;
      if (/^\/api\/support\/internal-tasks(?:\/|$)/.test(path) && data.result && typeof data.result === "object") {
        error.result = data.result;
      }
      if (/^\/api\/support\/(?:tasks\/[^/]+\/status(?:[?]|$)|task-status\/requests(?:[/?]|$))/.test(path)) {
        if (typeof data.code === "string") error.code = data.code;
        if (data.receipt && typeof data.receipt === "object" && !Array.isArray(data.receipt)) error.receipt = data.receipt;
      }
      if (data.assignment && typeof data.assignment === "object") error.assignment = data.assignment;
      if (data.timer && typeof data.timer === "object") error.timer = data.timer;
      if (data.manual && typeof data.manual === "object") error.manual = data.manual;
      if (withResponseMeta && (path === "/api/support/tickets" || path.startsWith("/api/support/ticket-intake/"))) {
        if (data.intake && typeof data.intake === "object") error.intake = data.intake;
        if (data.intakeRecorded === false) error.intakeRecorded = false;
      }
      throw error;
    }

    return withResponseMeta ? { status: response.status, data } : data;
  });
};

const loadScript = (src) =>
  new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${src}"]`);
    if (existing) {
      if (existing.dataset.loaded === "true") {
        resolve();
        return;
      }
      existing.addEventListener("load", () => resolve(), { once: true });
      existing.addEventListener("error", () => reject(new Error(`Failed to load ${src}`)), {
        once: true,
      });
      return;
    }

    const script = document.createElement("script");
    script.src = src;
    script.async = true;
    script.defer = true;
    script.addEventListener(
      "load",
      () => {
        script.dataset.loaded = "true";
        resolve();
      },
      { once: true }
    );
    script.addEventListener("error", () => reject(new Error(`Failed to load ${src}`)), {
      once: true,
    });
    document.head.appendChild(script);
  });

const initGa4 = () => {
  if (!gaMeasurementId) {
    return;
  }

  loadScript(`https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(gaMeasurementId)}`)
    .then(() => {
      window.dataLayer = window.dataLayer || [];
      window.gtag = window.gtag || function gtag() { window.dataLayer.push(arguments); };

      window.gtag("js", new Date());
      window.gtag("config", gaMeasurementId, { send_page_view: false });

      const trackPageView = () => {
        window.gtag("event", "page_view", {
          page_location: window.location.href,
          page_path: `${window.location.pathname}${window.location.hash || ""}`,
          page_title: document.title,
        });
      };

      trackPageView();
      window.addEventListener("hashchange", trackPageView);
    })
    .catch(() => {
      // Analytics is optional; fail silently for users.
    });
};

initGa4();

const header = document.querySelector("[data-header]");
const navToggle = document.querySelector("[data-nav-toggle]");
const navMenu = document.querySelector("[data-nav-menu]");
const navLinks = Array.from(document.querySelectorAll('.nav-links a[href^="#"]'));

const setNavState = (isOpen) => {
  if (!header || !navToggle) {
    return;
  }
  header.classList.toggle("nav-open", isOpen);
  navToggle.setAttribute("aria-expanded", String(isOpen));
  document.body.classList.toggle("nav-is-open", isOpen);
};

navToggle?.addEventListener("click", () => {
  const isOpen = header?.classList.contains("nav-open");
  setNavState(!isOpen);
});

navMenu?.querySelectorAll("a").forEach((link) => {
  link.addEventListener("click", () => setNavState(false));
});

document.addEventListener("pointerdown", (event) => {
  if (!header?.classList.contains("nav-open")) {
    return;
  }

  const target = event.target;
  if (target instanceof Node && header.contains(target)) {
    return;
  }

  setNavState(false);
});

window.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    setNavState(false);
  }
});

const updateHeader = () => {
  if (!header) {
    return;
  }
  header.classList.toggle("is-scrolled", window.scrollY > 24);
};

window.addEventListener("scroll", updateHeader, { passive: true });
updateHeader();

const sectionTargets = navLinks
  .map((link) => document.querySelector(link.getAttribute("href")))
  .filter(Boolean);

if ("IntersectionObserver" in window && sectionTargets.length) {
  const setActiveNavLink = (id) => {
    navLinks.forEach((link) => {
      const isActive = link.getAttribute("href") === `#${id}`;
      link.classList.toggle("is-active", isActive);
      if (isActive) {
        link.setAttribute("aria-current", "page");
      } else {
        link.removeAttribute("aria-current");
      }
    });
  };

  const navObserver = new IntersectionObserver(
    (entries) => {
      const visibleEntry = entries
        .filter((entry) => entry.isIntersecting)
        .sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];

      if (visibleEntry?.target?.id) {
        setActiveNavLink(visibleEntry.target.id);
      }
    },
    {
      threshold: [0.18, 0.32, 0.55],
      rootMargin: "-22% 0px -58% 0px",
    }
  );

  sectionTargets.forEach((section) => navObserver.observe(section));
}

const authNavLinks = {
  signin: Array.from(document.querySelectorAll('[data-auth-link="signin"]')),
  support: Array.from(document.querySelectorAll('[data-auth-link="support"]')),
};

const setAuthNavigation = (user = readStoredAuthUser()) => {
  const isSignedIn = Boolean(user?.sessionToken);
  authNavLinks.signin.forEach((link) => {
    link.hidden = isSignedIn;
  });
  authNavLinks.support.forEach((link) => {
    link.hidden = !isSignedIn;
  });
};

setAuthNavigation();

const revealElements = Array.from(document.querySelectorAll("[data-reveal]"));
if ("IntersectionObserver" in window) {
  const observer = new IntersectionObserver(
    (entries, obs) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) {
          return;
        }
        entry.target.classList.add("is-visible");
        obs.unobserve(entry.target);
      });
    },
    { threshold: 0.2, rootMargin: "0px 0px -10% 0px" }
  );

  revealElements.forEach((el) => observer.observe(el));
} else {
  revealElements.forEach((el) => el.classList.add("is-visible"));
}

const videoModal = document.querySelector("[data-video-modal]");
if (videoModal) {
  const videoFrame = videoModal.querySelector("[data-video-modal-iframe]");
  const videoTitle = videoModal.querySelector("[data-video-modal-title]");
  const closeButtons = Array.from(videoModal.querySelectorAll("[data-video-modal-close]"));
  const triggers = Array.from(document.querySelectorAll("[data-product-video]"));

  let lastActiveElement = null;

  const closeVideoModal = () => {
    if (!videoFrame) {
      return;
    }

    videoModal.classList.remove("is-open");
    videoModal.hidden = true;
    document.body.classList.remove("video-modal-open");
    videoFrame.setAttribute("src", "");

    if (lastActiveElement instanceof HTMLElement) {
      lastActiveElement.focus();
    }
  };

  const openVideoModal = (trigger) => {
    const url = trigger.dataset.videoUrl;
    if (!url || !videoFrame) {
      return;
    }

    lastActiveElement = document.activeElement;
    if (videoTitle) {
      videoTitle.textContent = trigger.dataset.videoTitle || "Product video";
    }

    videoFrame.setAttribute("src", url);
    videoModal.hidden = false;
    document.body.classList.add("video-modal-open");

    requestAnimationFrame(() => {
      videoModal.classList.add("is-open");
      closeButtons[0]?.focus();
    });
  };

  triggers.forEach((trigger) => {
    trigger.addEventListener("click", () => openVideoModal(trigger));
  });

  closeButtons.forEach((button) => {
    button.addEventListener("click", closeVideoModal);
  });

  videoModal.addEventListener("click", (event) => {
    const target = event.target;
    if (target instanceof HTMLElement && target.hasAttribute("data-video-modal-close")) {
      closeVideoModal();
    }
  });

  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !videoModal.hidden) {
      closeVideoModal();
    }
  });
}

const authPanel = document.querySelector("[data-auth-panel]");
if (authPanel) {
  // Hide social-auth section if no providers are configured (prevents
  // visitors hitting Google's "invalid_client" error popup in production).
  const facebookConfigured = false; // not wired up yet
  if (!googleClientId) {
    const googleBtn = authPanel.querySelector('[data-social-provider="google"]');
    if (googleBtn) googleBtn.hidden = true;
  }
  if (!facebookConfigured) {
    const fbBtn = authPanel.querySelector('[data-social-provider="facebook"]');
    if (fbBtn) fbBtn.hidden = true;
  }
  if (!googleClientId && !facebookConfigured) {
    const divider = authPanel.querySelector(".auth-divider");
    const social = authPanel.querySelector(".social-auth");
    if (divider) divider.hidden = true;
    if (social) social.hidden = true;
  }

  const tabs = Array.from(authPanel.querySelectorAll("[data-auth-tab]"));
  const forms = Array.from(authPanel.querySelectorAll("[data-auth-form]"));
  const feedback = authPanel.querySelector("[data-auth-feedback]");
  const authStatus = authPanel.querySelector("[data-auth-status]");
  const logoutButton = authPanel.querySelector("[data-auth-logout]");
  const socialButtons = Array.from(authPanel.querySelectorAll("[data-social-provider]"));

  let googleTokenClient = null;
  let googleClientReady = false;
  let googleClientLoading = null;

  const setFeedback = (message, isError = false) => {
    if (!feedback) {
      return;
    }
    feedback.textContent = message;
    feedback.classList.toggle("is-error", isError);
  };

  const setAuthStatus = (message = "Not signed in") => {
    if (authStatus) {
      authStatus.textContent = message;
    }
  };

  const persistUser = (user) => {
    if (user) {
      browserStorage.setItem(authStorageKey, JSON.stringify(user));
      setAuthStatus(`Signed in as ${user.name || user.email || "authenticated user"}`);
      if (logoutButton) {
        logoutButton.hidden = false;
      }
    } else {
      browserStorage.removeItem(authStorageKey);
      setAuthStatus("Not signed in");
      if (logoutButton) {
        logoutButton.hidden = true;
      }
    }

    window.dispatchEvent(new CustomEvent("abit-auth-change", { detail: user || null }));
  };

  const setAuthMode = (mode) => {
    tabs.forEach((tab) => {
      const isActive = tab.dataset.authTab === mode;
      tab.classList.toggle("is-active", isActive);
      tab.setAttribute("aria-selected", String(isActive));
    });

    forms.forEach((form) => {
      const isActive = form.dataset.authForm === mode;
      form.hidden = !isActive;
    });

    socialButtons.forEach((button) => {
      button.dataset.authIntent = mode;
    });

    setFeedback("");
  };

  const getErrorMessage = (error, fallback) =>
    error instanceof Error && error.message ? error.message : fallback;

  const apiRequest = async (path, payload) => {
    return apiJsonRequest(path, { method: "POST", payload });
  };

  const completeSocialAuth = async (payload, intent = "signup") => {
    if (!payload?.email) {
      setFeedback("Social authentication failed. Please try again.", true);
      return;
    }

    const { user } = await apiRequest("/api/social-auth", {
      name: payload.name,
      email: payload.email,
      provider: payload.provider,
      googleSub: payload.googleSub,
      accessToken: payload.accessToken,
    });

    persistUser(user);
    const modeLabel = intent === "signin" ? "Sign-in" : "Sign-up";
    setFeedback(`${modeLabel} with ${payload.provider} completed successfully.`);
    if (window.location.hash !== "#account-access") {
      window.location.hash = "#account-access";
    }
  };

  const ensureGoogleClient = () => {
    if (!googleClientId) {
      return Promise.reject(
        new Error("Google sign-in is not configured yet. Please add VITE_GOOGLE_CLIENT_ID.")
      );
    }

    if (googleClientReady && googleTokenClient) {
      return Promise.resolve();
    }

    if (googleClientLoading) {
      return googleClientLoading;
    }

    googleClientLoading = loadScript("https://accounts.google.com/gsi/client")
      .then(() => {
        if (!window.google?.accounts?.oauth2) {
          throw new Error("Google authentication SDK failed to initialize.");
        }

        googleTokenClient = window.google.accounts.oauth2.initTokenClient({
          client_id: googleClientId,
          scope: "openid profile email",
          callback: () => {},
          error_callback: (error) => {
            const details = error?.message || error?.type || "Google login was cancelled.";
            setFeedback(`Google sign-in failed: ${details}`, true);
          },
        });

        googleClientReady = true;
      })
      .finally(() => {
        googleClientLoading = null;
      });

    return googleClientLoading;
  };

  const fetchGoogleProfile = async (accessToken) => {
    const response = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", {
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    if (!response.ok) {
      throw new Error("Unable to read your Google profile.");
    }

    return response.json();
  };

  const providerLogin = async (provider, intent = "signup") => {
    if (provider !== "google") {
      setFeedback("Facebook login is not configured in this environment yet.", true);
      return;
    }

    try {
      await ensureGoogleClient();

      await new Promise((resolve, reject) => {
        googleTokenClient.callback = async (tokenResponse) => {
          if (tokenResponse?.error) {
            reject(new Error(tokenResponse.error_description || tokenResponse.error));
            return;
          }

          try {
            const profile = await fetchGoogleProfile(tokenResponse.access_token);
            await completeSocialAuth(
              {
                provider: "Google",
                email: profile.email,
                name: profile.name,
                googleSub: profile.sub,
                accessToken: tokenResponse.access_token,
              },
              intent
            );
            resolve();
          } catch (error) {
            reject(error);
          }
        };

        googleTokenClient.requestAccessToken({ prompt: "select_account" });
      });
    } catch (error) {
      const message =
        error instanceof Error && error.message
          ? error.message
          : "Google sign-in could not be completed. Please try again.";
      setFeedback(message, true);
    }
  };

  tabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      setAuthMode(tab.dataset.authTab);
    });
  });

  forms.forEach((form) => {
    form.addEventListener("submit", async (event) => {
      event.preventDefault();

      const email = form.elements.email?.value?.trim().toLowerCase() ?? "";
      const password = form.elements.password?.value ?? "";
      const submitButton = form.querySelector('button[type="submit"]');

      if (!email || !password) {
        setFeedback("Email and password are required.", true);
        return;
      }

      if (form.dataset.authForm === "signup") {
        const name = form.elements.name?.value?.trim() ?? "";
        const companyName = form.elements.companyName?.value?.trim() ?? "";
        const industry = form.elements.industry?.value?.trim() ?? "";
        const companySize = form.elements.companySize?.value?.trim() ?? "";
        const companyWebsite = form.elements.companyWebsite?.value?.trim() ?? "";
        const confirmPassword = form.elements.confirmPassword?.value ?? "";

        if (!name || !companyName || !industry) {
          setFeedback("Full name, company name, and industry are required.", true);
          return;
        }

        if (password !== confirmPassword) {
          setFeedback("Passwords do not match. Please try again.", true);
          return;
        }

        if (submitButton) {
          submitButton.disabled = true;
        }

        try {
          const { user } = await apiRequest("/api/register", {
            name,
            email,
            password,
            company: {
              name: companyName,
              industry,
              size: companySize,
              website: companyWebsite,
            },
          });

          persistUser(user);
          setFeedback(`Sign-up successful. ${companyName} is registered under ${industry}.`);
          form.reset();
        } catch (error) {
          setFeedback(
            getErrorMessage(error, "Registration could not be completed. Please try again."),
            true
          );
        } finally {
          if (submitButton) {
            submitButton.disabled = false;
          }
        }

        return;
      }

      if (submitButton) {
        submitButton.disabled = true;
      }

      try {
        const { user } = await apiRequest("/api/signin", { email, password });
        persistUser(user);
        setFeedback("Signed in successfully. Welcome back.");
        form.reset();
      } catch (error) {
        setFeedback(getErrorMessage(error, "Sign-in could not be completed. Please try again."), true);
      } finally {
        if (submitButton) {
          submitButton.disabled = false;
        }
      }
    });
  });

  socialButtons.forEach((button) => {
    button.addEventListener("click", () => {
      const provider = button.dataset.socialProvider;
      if (!provider) {
        setFeedback("Unsupported provider selected.", true);
        return;
      }
      const intent = button.dataset.authIntent || "signup";
      providerLogin(provider, intent);
    });
  });

  logoutButton?.addEventListener("click", () => {
    persistUser(null);
    setFeedback("You have been signed out.");
  });

  let activeUser = null;
  activeUser = readStoredAuthUser();
  persistUser(activeUser);
  setAuthMode("signup");
}

const supportPortal = document.querySelector("[data-support-portal]");
if (supportPortal) {
  const savedTheme = browserStorage.getItem("abit-support-theme");
  const systemDark = window.matchMedia("(prefers-color-scheme: dark)");
  const applySupportTheme = (value) => {
    const theme = value === "light" || value === "dark" ? value :
      (systemDark.matches ? "dark" : "light");
    document.documentElement.dataset.supportTheme = theme;
    return theme;
  };
  applySupportTheme(savedTheme);
  const signedOutShell = supportPortal.querySelector("[data-support-signed-out]");
  const signedInShell = supportPortal.querySelector("[data-support-signed-in]");
  const loginForm = supportPortal.querySelector("[data-support-login-form]");
  const authPending = supportPortal.querySelector("[data-support-auth-pending]");
  const authPendingShell = supportPortal.querySelector("[data-support-auth-shell]");
  const authPendingTitle = supportPortal.querySelector("[data-support-auth-title]");
  const authPendingMessage = supportPortal.querySelector("[data-support-auth-message]");
  const authRetryButton = supportPortal.querySelector("[data-support-auth-retry]");
  const authSignoutButton = supportPortal.querySelector("[data-support-auth-signout]");
  const forgotPasswordButton = supportPortal.querySelector("[data-support-forgot-password]");
  const accessRequestForm = supportPortal.querySelector("[data-support-signup-form]");
  const accessRequestFeedback = supportPortal.querySelector("[data-support-signup-feedback]");
  const ticketForm = supportPortal.querySelector("[data-support-ticket-form]");
  const selectedFilesBox = supportPortal.querySelector("[data-support-selected-files]");
  let clientIntake = null;
  let clientTicketSubmitting = false;
  let clientDraftGeneration = 0;
  const clientDraftReaders = new Set();
  const supportDownloadControllers = new Set();
  const taskThreadRequests = new Map();
  const taskReplyDrafts = new Map();
  const statusScopeUncertain = new Set();
  let taskScopeReady = false;
  let taskScopeFocus = null;
  let authFeedbackGeneration = 0;
  let signOutPending = null;
  const projectSelect = supportPortal.querySelector("[data-support-project-select]");
  const authStatus = supportPortal.querySelector("[data-auth-status]");
  const authFeedback = supportPortal.querySelector("[data-auth-feedback]");
  const logoutButton = supportPortal.querySelector("[data-auth-logout]");
  const alertBox = supportPortal.querySelector("[data-support-alert]");
  const userHeading = supportPortal.querySelector("[data-support-user]");
  const userCopy = supportPortal.querySelector("[data-support-copy]");
  const metrics = supportPortal.querySelector("[data-support-metrics]");
  const ticketsList = supportPortal.querySelector("[data-support-tickets]");
  const projectsList = supportPortal.querySelector("[data-support-projects]");
  const tasksList = supportPortal.querySelector("[data-support-tasks]");
  const ticketCount = supportPortal.querySelector("[data-support-ticket-count]");
  const projectCount = supportPortal.querySelector("[data-support-project-count]");
  const taskCount = supportPortal.querySelector("[data-support-task-count]");
  const supportTabButtons = Array.from(supportPortal.querySelectorAll("[data-support-tab]"));
  const supportViews = Array.from(supportPortal.querySelectorAll("[data-support-view]"));
  const taskFilterButtons = Array.from(supportPortal.querySelectorAll("[data-task-status]"));
  const taskFilterCounts = Array.from(supportPortal.querySelectorAll("[data-task-filter-count]"));
  const topToolbar = document.createElement("div");
  topToolbar.className = "support-premium-toolbar";
  topToolbar.innerHTML =
    '<div class="support-premium-toolbar__title"><strong>ABiT Support Portal</strong>' +
    '<span>Live ERPNext projects and support operations</span></div>' +
    '<div class="sp-toolbar-actions"><label class="support-premium-search">' + icon("search") +
    '<input type="search" placeholder="Search tasks or companies..." aria-label="Search tasks" data-premium-search></label>' +
    '<button type="button" class="support-theme-toggle" data-theme-toggle aria-label="Switch light and dark appearance">' +
    icon("moon") + '<span>Appearance</span></button>' +
    '<div class="sp-top-profile"><span class="sp-top-avatar">AB</span><span class="sp-top-name">Signed in</span></div></div>';
  supportPortal.querySelector(".support-app-content")?.prepend(topToolbar);
  topToolbar.querySelector("[data-theme-toggle]")?.addEventListener("click", () => {
    const theme = document.documentElement.dataset.supportTheme === "dark" ? "light" : "dark";
    browserStorage.setItem("abit-support-theme", theme);
    applySupportTheme(theme);
  });
  const applyPremiumSearch = ({ fromInput = false } = {}) => {
    const input = topToolbar.querySelector("[data-premium-search]");
    if (activeSupportTabName === "tasks") {
      if (fromInput) taskSearchQuery = input?.value || "";
      else if (input) input.value = taskSearchQuery;
      applyTaskVisibility(); return;
    }
    if (activeSupportTabName === "dashboard" && verifiedSupportAccess.isAdmin) {
      if (fromInput) adminTaskFilters.query = input?.value || "";
      else if (input) input.value = adminTaskFilters.query;
      const query = adminTaskFilters.query.trim().toLowerCase();
      adminPanel.querySelectorAll("[data-support-company-search]").forEach(row => {
        row.hidden = Boolean(query && !row.dataset.supportCompanySearch.toLowerCase().includes(query));
      });
      const results = adminPanel.querySelector("[data-admin-task-results]");
      if (results) results.innerHTML = renderSupportAdminTaskResults(adminAssignmentTasks, adminTaskFilters,
        freshOperations() && verifiedSupportAccess.isAdmin, freshOperations() ? verifiedSupportUser : null);
      syncTaskStatusScopeControls();
      return;
    }
    const query = (input?.value || "").trim().toLowerCase();
    if (activeSupportTabName === "dashboard" && verifiedSupportAccess.kind === "Assignee") return;
    if (activeSupportTabName === "task-reports" && verifiedSupportAccess.kind === "Assignee") {
      if (fromInput) personalReportFilters = { ...personalReportFilters, query: input?.value || "" };
      else if (input) input.value = personalReportFilters.query || "";
      renderAssigneeInsights();
      return;
    }
    if (activeSupportTabName === "my-tasks" && verifiedSupportAccess.isStaff) {
      if (fromInput) personalTaskFilters = { ...personalTaskFilters, query: input?.value || "" };
      else if (input) input.value = personalTaskFilters.query || "";
      renderPersonalTasks();
      return;
    }
    if (verifiedSupportAccess.isStaff && activeSupportTabName === "projects") {
      let visible = 0;
      supportPortal.querySelectorAll("[data-project-search]").forEach(row => {
        row.hidden = Boolean(query && !row.dataset.projectSearch.includes(query));
        if (!row.hidden) visible++;
      });
      const empty = projectsList?.querySelector("[data-project-search-empty]");
      if (empty) empty.hidden = visible > 0 || !query;
      if (projectCount) projectCount.textContent = String(visible);
      return;
    }
    if (verifiedSupportAccess.isStaff) supportPortal.querySelectorAll("[data-support-company-search]").forEach(row => {
      row.hidden = Boolean(query && !row.dataset.supportCompanySearch.toLowerCase().includes(query));
    });
    const company = adminPanel.querySelector("[data-admin-company]")?.value || "";
    const status = adminPanel.querySelector("[data-admin-status]")?.value || "";
    const currentView = supportViews.find(view => view.dataset.supportView === activeSupportTabName);
    const rows = currentView?.querySelectorAll(".sp-task-table tbody tr") || [];
    rows.forEach((row) => {
      const adminRow = row.hasAttribute("data-admin-task-company");
      row.hidden = Boolean((query && !row.textContent.toLowerCase().includes(query)) ||
        (adminRow && company && row.dataset.adminTaskCompany !== company) ||
        (adminRow && status && row.dataset.adminTaskStatus !== status));
    });
  };
  topToolbar.querySelector("[data-premium-search]")?.addEventListener("input", () => applyPremiumSearch({ fromInput: true }));
  const sidebarNav = supportPortal.querySelector(".support-app-nav");
  const navIcons = { dashboard:"home",tasks:"tasks","new-task":"plus",projects:"folder",account:"user" };
  sidebarNav?.querySelectorAll("[data-support-tab]").forEach((button) => {
    const first = button.querySelector("span");
    if (first) first.innerHTML=icon(navIcons[button.dataset.supportTab]||"tasks");
  });
  const assigneeReportsNav = document.createElement("button");
  assigneeReportsNav.type = "button";
  assigneeReportsNav.className = "support-app-nav__item";
  assigneeReportsNav.dataset.supportTab = "task-reports";
  assigneeReportsNav.hidden = true;
  assigneeReportsNav.innerHTML = '<span aria-hidden="true">' + icon("tasks") + '</span><span>Reports</span>';
  sidebarNav?.querySelector('[data-support-tab="account"]')?.before(assigneeReportsNav);
  supportTabButtons.push(assigneeReportsNav);
  const sidebarLinks = document.createElement("div");
  sidebarLinks.className = "sp-sidebar-links";
  sidebarNav?.after(sidebarLinks);
  // The original Support buttons remain in their original nav and order.
  const devPulseTemplate = document.createElement("template");
  devPulseTemplate.innerHTML = renderSupportDevPulseNavigation();
  const devPulseNav = devPulseTemplate.content.firstElementChild;
  sidebarNav?.after(devPulseNav);
  const devPulseButtons = Array.from(devPulseNav.querySelectorAll("[data-support-tab]"));
  supportTabButtons.push(...devPulseButtons);
  const sidebarFooter = supportPortal.querySelector(".support-app-sidebar__footer");
  if (sidebarFooter) sidebarFooter.innerHTML =
    '<div class="sp-help">'+icon("chat")+'<div><strong>Need help?</strong><small>ABiT support team</small></div></div>'+
    '<button type="button" class="sp-help-button" data-sidebar-request>Request support</button>';  const sidebarCompany = supportPortal.querySelector("[data-support-sidebar-company]");
  const sidebarUser = supportPortal.querySelector("[data-support-sidebar-user]");
  const staffRefreshStatus = document.createElement("div");
  staffRefreshStatus.className = "support-staff-sync-status";
  staffRefreshStatus.hidden = true;
  staffRefreshStatus.setAttribute("role", "status");
  topToolbar.after(staffRefreshStatus);
  const storageNotice = document.createElement("p");
  storageNotice.className = "support-staff-sync-status"; storageNotice.dataset.supportStorageNotice = "true";
  storageNotice.setAttribute("role", "status"); storageNotice.hidden = true;
  staffRefreshStatus.after(storageNotice);
  const updateStorageNotice = () => {
    const tabOnly = Boolean(getStoredAuthToken()) && browserStorage.getPersistenceStatus(authStorageKey).tabOnly;
    storageNotice.hidden = !tabOnly;
    storageNotice.textContent = tabOnly ? "Browser storage is unavailable. This session is available in this tab only; sign in again after a reload." : "";
  };
  const supportRefreshMs = 60_000;
  let lastWorkspaceSyncAt = null;
  let supportRefreshTimer = null;
  const sessionGate = createSupportSessionGate({ readToken: getStoredAuthToken });
  let supportTasks = [];
  let adminAssignmentTasks = [];
  let activeTaskStatus = "all";
  let taskSearchQuery = "";
  let adminTaskFilters = { query: "", company: "", status: "" };
  let verifiedSupportAccess = supportWorkspaceAccess(null);
  let verifiedSupportUser = null;
  let verifiedSessionToken = "";
  let authProgressStartedAt = null;
  let authProgressTimer = null;
  let activeSupportTabName = "dashboard";
  const syncDevPulseNavigation = ({ revealActive = false } = {}) => {
    const state = supportDevPulseMenuState({
      isStaff: verifiedSupportAccess.isStaff,
      visibleTabs: devPulseButtons.filter(button => !button.hidden).map(button => button.dataset.supportTab),
      activeTab: activeSupportTabName, expanded: devPulseNav.open, revealActive,
    });
    devPulseNav.hidden = !state.visible;
    devPulseNav.open = state.expanded;
    devPulseNav.classList.toggle("has-active-child", state.active);
  };
  let personalTasks = [];
  let personalTaskOverview = null;
  let personalTaskFilters = {};
  let personalReportFilters = {};
  let personalInsightsRefreshError = "";
  let personalTaskError = "";
  let personalTaskLoading = false;
  let personalTimeState = {};
  const personalTotals = createSupportPersonalTotalsCoordinator({
    request: (path, options) => apiJsonRequest(path, options),
    onChange: (result, state) => applyPersonalTotals(result, state),
  });
  let roleRefreshRetries = 0;
  const staffView = document.createElement("section");
  staffView.className = "support-view";
  staffView.dataset.supportView = "my-tasks";
  staffView.hidden = true;
  supportViews[0]?.parentElement?.append(staffView);
  supportViews.push(staffView);
  const staffNav = devPulseNav.querySelector('[data-support-tab="my-tasks"]');
  const assigneeReportsView = document.createElement("section");
  assigneeReportsView.className = "support-view";
  assigneeReportsView.dataset.supportView = "task-reports";
  assigneeReportsView.hidden = true;
  supportViews[0]?.parentElement?.append(assigneeReportsView);
  supportViews.push(assigneeReportsView);
  const applicationsView = document.createElement("section");
  applicationsView.className = "support-view";
  applicationsView.dataset.supportView = "applications";
  applicationsView.hidden = true;
  supportViews[0]?.parentElement?.append(applicationsView);
  supportViews.push(applicationsView);
  const applicationsNav = devPulseNav.querySelector('[data-support-tab="applications"]');
  const hasFreshApplicationAccess = () => Boolean(verifiedSupportAccess.isAdmin && verifiedSupportUser &&
    verifiedSessionToken && verifiedSessionToken === getStoredAuthToken());
  const applicationsController = createSupportApplicationsController({
    request: (path, options = {}) => apiJsonRequest(path, { ...options, auth: true }),
    onChange: state => {
      if (!hasFreshApplicationAccess() || !state.authorized) {
        applicationsView.innerHTML = "";
        applicationsView.hidden = true;
        applicationsNav.hidden = true;
        return;
      }
      applicationsView.innerHTML = renderSupportApplications(state);
    },
    onAccessLost: error => {
      handleSupportAccessLost(error, "Application access changed. Refreshing your workspace.");
    },
  });
  const syncApplicationIdentity = () => applicationsController.setIdentity(
    hasFreshApplicationAccess() ? verifiedSupportUser : null,
    hasFreshApplicationAccess() ? verifiedSessionToken : ""
  );
  const applicationFormValues = form => {
    const data = new FormData(form);
    const draft = applicationsController.getState().draft || {};
    return { code: data.get("code"), name: data.get("name"), category: data.get("category"), owner: data.get("owner"),
      company: data.get("company") ?? draft.company, state: data.get("state") ?? draft.state,
      projectIds: data.getAll("projectIds"), reason: data.get("reason") };
  };
  applicationsView.addEventListener("click", event => {
    if (!syncApplicationIdentity()) return;
    const button = event.target.closest("button");
    if (!button || button.disabled) return;
    if (button.hasAttribute("data-application-refresh")) applicationsController.load();
    else if (button.hasAttribute("data-application-reload")) applicationsController.reload();
    else if (button.hasAttribute("data-application-cancel")) applicationsController.cancel();
    else if (button.hasAttribute("data-application-new")) {
      if (applicationsController.create()) applicationsView.querySelector('[name="code"]')?.focus();
    } else if (button.hasAttribute("data-application-edit")) {
      if (applicationsController.edit(button.dataset.applicationEdit)) applicationsView.querySelector('[name="name"]')?.focus();
    } else if (button.hasAttribute("data-application-archive")) {
      if (applicationsController.edit(button.dataset.applicationArchive, true)) applicationsView.querySelector('[name="reason"]')?.focus();
    }
  });
  applicationsView.addEventListener("change", event => {
    if (!syncApplicationIdentity() || event.target.name !== "company") return;
    const form = event.target.closest("[data-application-form]");
    if (form && applicationsController.changeCompany(applicationFormValues(form))) applicationsView.querySelector('[name="company"]')?.focus();
  });
  applicationsView.addEventListener("submit", async event => {
    const form = event.target.closest("[data-application-form]");
    if (!form) return;
    event.preventDefault();
    if (!syncApplicationIdentity()) return;
    await applicationsController.save(applicationFormValues(form));
  });
  const internalView = document.createElement("section");
  internalView.className = "support-view";
  internalView.dataset.supportView = "internal-task";
  internalView.hidden = true;
  supportViews[0]?.parentElement?.append(internalView);
  supportViews.push(internalView);
  const internalNav = devPulseNav.querySelector('[data-support-tab="internal-task"]');
  const hasFreshInternalAccess = () => Boolean(verifiedSupportAccess.canCreateInternalTask && verifiedSupportUser &&
    verifiedSessionToken && verifiedSessionToken === getStoredAuthToken());
  let internalRecoveryStorage = null;
  try { internalRecoveryStorage = window.sessionStorage; } catch { /* Creation fails closed if recovery cannot be saved. */ }
  const internalController = createSupportInternalController({
    request: (path, options = {}) => apiJsonRequest(path, { ...options, auth: true }),
    storage: internalRecoveryStorage,
    onChange: state => {
      if (!hasFreshInternalAccess() || !state.authorized) {
        internalView.innerHTML = "";
        internalView.hidden = true;
        internalNav.hidden = true;
        return;
      }
      internalView.innerHTML = renderSupportInternalTask(state);
    },
    onAccessLost: error => {
      handleSupportAccessLost(error, "Internal task access changed. Refreshing your workspace.");
    },
    onOutcome: outcome => {
      if (outcome.creation.status === "CREATED" && outcome.assignment.status === "CONFIRMED") loadSupportOverview({ silent: true });
    },
  });
  const syncInternalIdentity = () => internalController.setIdentity(
    hasFreshInternalAccess() ? verifiedSupportUser : null,
    hasFreshInternalAccess() ? verifiedSessionToken : ""
  );
  const internalFormValues = form => {
    const data = new FormData(form);
    const draft = internalController.getState().draft || {};
    return { subject: data.get("subject") || "", details: data.get("details") || "", projectId: data.get("projectId") || "",
      applicationId: data.get("applicationId") || "", assignee: data.get("assignee") ?? draft.assignee,
      priority: data.get("priority") || "Medium", dueDate: data.get("dueDate") || null };
  };
  internalView.addEventListener("click", event => {
    if (!syncInternalIdentity()) return;
    const button = event.target.closest("button");
    if (!button || button.disabled) return;
    if (button.hasAttribute("data-internal-refresh")) {
      const form = internalView.querySelector("[data-internal-task-form]");
      if (form && !internalController.getState().submission) internalController.change(internalFormValues(form));
      internalController.load();
    } else if (button.hasAttribute("data-internal-status")) internalController.checkStatus();
    else if (button.hasAttribute("data-internal-resubmit")) internalController.sendOriginal();
    else if (button.hasAttribute("data-internal-retry")) internalController.retry(button.dataset.internalRetry);
    else if (button.hasAttribute("data-internal-new")) {
      if (internalController.newDraft()) internalView.querySelector('[name="subject"]')?.focus();
    } else if (button.hasAttribute("data-internal-my-tasks")) activateSupportTab("my-tasks");
  });
  internalView.addEventListener("change", event => {
    if (!syncInternalIdentity() || !["projectId", "assignee"].includes(event.target.name)) return;
    const form = event.target.closest("[data-internal-task-form]");
    const fieldName = event.target.name;
    if (form && internalController.change(internalFormValues(form))) internalView.querySelector('[name="' + fieldName + '"]')?.focus();
  });
  internalView.addEventListener("submit", async event => {
    const form = event.target.closest("[data-internal-task-form]");
    if (!form) return;
    event.preventDefault();
    if (!syncInternalIdentity()) return;
    await internalController.submit(internalFormValues(form), event.submitter?.value === "start");
  });
  const operationViews = {};
  const operationNavs = {};
  const timeView = document.createElement("section");
  timeView.className = "support-view"; timeView.dataset.supportView = "time"; timeView.hidden = true;
  supportViews[0]?.parentElement?.append(timeView); supportViews.push(timeView);
  operationViews.time = timeView;
  operationNavs.time = devPulseNav.querySelector('[data-support-tab="time"]');
  const freshOperations = () => Boolean(verifiedSupportAccess.isStaff && verifiedSupportUser &&
    verifiedSessionToken && verifiedSessionToken === getStoredAuthToken());
  let timeStateRefreshTimer = null;
  const stopTimeStateRefresh = () => {
    if (timeStateRefreshTimer !== null) window.clearInterval(timeStateRefreshTimer);
    timeStateRefreshTimer = null;
  };
  const syncTimeStateRefresh = state => {
    const enabled = freshOperations() && verifiedSupportAccess.canRecordTime &&
      activeSupportTabName === "time" && !document.hidden && supportTimeNeedsRefresh(state);
    if (!enabled) { stopTimeStateRefresh(); return; }
    if (timeStateRefreshTimer === null) timeStateRefreshTimer = window.setInterval(() => {
      if (freshOperations() && activeSupportTabName === "time" && !document.hidden)
        operationsController.refreshTime();
      else stopTimeStateRefresh();
    }, 15000);
  };
  const timerDisplayClock = createSupportTimerDisplayClock({
    paint: values => operationViews.time.querySelectorAll("[data-support-timer-display]").forEach(node => {
      const seconds = values.get(node.dataset.supportTimerDisplay);
      if (seconds !== undefined) node.textContent = formatSupportTimerSeconds(seconds);
    }),
  });
  const syncTimerDisplay = state => {
    syncTimeStateRefresh(state);
    timerDisplayClock.sync({
    identity: freshOperations() ? JSON.stringify([verifiedSupportUser.erpSite, verifiedSupportUser.erpUser, verifiedSessionToken]) : "",
    enabled: freshOperations() && state.authorized && verifiedSupportAccess.canRecordTime && activeSupportTabName === "time" && !document.hidden && state.time?.available === true,
    rows: [...(state.time?.active || []), ...(state.time?.history || []),
      ...(state.time?.multi?.active || []), ...(state.time?.multi?.history || [])],
    });
  };
  const operationsController = createSupportOperationsController({
    request: (path, options = {}) => apiJsonRequest(path, { ...options, auth: true, allowPhpFallback: false }),
    onChange: (state, meta = {}) => {
      const allowed = freshOperations() && state.authorized;
      const focused = operationViews.time.contains(document.activeElement) ? document.activeElement : null;
      const focusName = focused?.name, formKind = focused?.closest("form")?.getAttributeNames().find(name => name.startsWith("data-time-"));
      const selection = focused && ["text", "search", "textarea"].includes(focused.type) ? [focused.selectionStart, focused.selectionEnd, focused.selectionDirection] : null;
      const sameSurface = !state.externalTimeTracking?.url && !state.time?.externalTimeTracking?.url;
      if (!(allowed && verifiedSupportAccess.canRecordTime && sameSurface && patchSupportTimeReadView(operationViews.time, state, meta))) {
        operationViews.time.innerHTML = allowed && verifiedSupportAccess.canRecordTime ? renderSupportTime(state) : "";
        const form = formKind && operationViews.time.querySelector("form[" + formKind + "]");
        const next = form && [...form.elements].find(field => field.name === focusName);
        if (next && !next.disabled && !meta.clearDrafts?.length) { next.focus({ preventScroll: true }); if (selection) next.setSelectionRange(...selection); }
      }
      syncTimerDisplay(state);
      operationNavs.time.hidden = !allowed || !verifiedSupportAccess.canRecordTime;
      if (!allowed) operationViews.time.hidden = true;
    },
    onAccessLost: error => {
      handleSupportAccessLost(error, "Your staff permissions changed. Refreshing your workspace.");
    },
    onVerified: () => {
      personalTotals.invalidate();
      loadSupportOverview({ silent: true, force: true });
    },
  });

  // Assignment is a contextual row dialog, with its own controller so assignment
  // reads/recovery cannot replace an unsaved Time form or change the active tab.
  const assignmentDialog = document.createElement("dialog");
  assignmentDialog.className = "support-assignment-dialog";
  assignmentDialog.dataset.supportAssignmentDialog = "";
  assignmentDialog.setAttribute("aria-labelledby", "support-assignment-title");
  assignmentDialog.innerHTML = '<header class="support-assignment-dialog__header">' +
    '<h2 id="support-assignment-title" data-support-assignment-title>Assign task</h2>' +
    '<button type="button" class="sp-plain-btn" data-support-assignment-close>Close</button></header>' +
    '<p class="support-assignment-dialog__notice" data-support-assignment-notice role="status" hidden></p>' +
    '<div data-support-assignment-body></div>';
  supportPortal.append(assignmentDialog);
  const assignmentBody = assignmentDialog.querySelector("[data-support-assignment-body]");
  const assignmentTitle = assignmentDialog.querySelector("[data-support-assignment-title]");
  const assignmentNotice = assignmentDialog.querySelector("[data-support-assignment-notice]");
  let assignmentTrigger = null, assignmentRestoreTaskId = "", assignmentFocusPending = false;
  const assignmentController = createSupportOperationsController({
    request: (path, options = {}) => {
      if (!freshOperations() || !verifiedSupportAccess.isAdmin)
        throw Object.assign(new Error("Your current Admin access must be verified."), { status: 403 });
      return apiJsonRequest(path, { ...options, auth: true, sessionToken: verifiedSessionToken, allowPhpFallback: false });
    },
    onChange: state => {
      const allowed = freshOperations() && verifiedSupportAccess.isAdmin && state.authorized && state.admin;
      if (!allowed) {
        if (assignmentDialog.open) assignmentDialog.close();
        assignmentBody.innerHTML = ""; assignmentDialog.dataset.taskId = "";
        assignmentFocusPending = false;
        return;
      }
      assignmentDialog.dataset.taskId = state.taskId;
      const reassign = state.assignmentCommand?.state === "PENDING"
        ? state.assignmentCommand.payload.action === "REASSIGN" : state.assignment?.nativeAssignments?.length > 0;
      assignmentTitle.textContent = reassign ? "Reassign task" : "Assign task";
      assignmentBody.innerHTML = renderSupportAssignmentDialog(state);
      if (assignmentDialog.open && assignmentFocusPending && !state.busy && state.assignment) {
        assignmentBody.querySelector('select[name="assignee"]:not(:disabled)')?.focus({ preventScroll: true });
        assignmentFocusPending = false;
      }
    },
    onAccessLost: error => {
      if (freshOperations()) handleSupportAccessLost(error, "Your assignment permissions changed. Verifying your current workspace.");
    },
    onVerified: () => {
      if (freshOperations() && verifiedSupportAccess.isAdmin) loadSupportOverview({ silent: true, force: true });
    },
  });
  const syncAssignmentIdentity = () => assignmentController.setIdentity(
    freshOperations() && verifiedSupportAccess.isAdmin ? verifiedSupportUser : null,
    freshOperations() && verifiedSupportAccess.isAdmin ? verifiedSessionToken : "");
  const syncOperationsIdentity = () => {
    syncAssignmentIdentity();
    syncTaskStatusIdentity();
    return operationsController.setIdentity(
      freshOperations() ? verifiedSupportUser : null, freshOperations() ? verifiedSessionToken : "");
  };
  const closeAssignmentDialog = () => {
    if (assignmentDialog.open) assignmentDialog.close();
  };
  assignmentDialog.querySelector("[data-support-assignment-close]").addEventListener("click", closeAssignmentDialog);
  assignmentDialog.addEventListener("close", () => {
    assignmentFocusPending = false;
    if (!freshOperations() || !verifiedSupportAccess.isAdmin) return;
    const fallback = [...supportPortal.querySelectorAll("[data-support-assign-task]")].find(button =>
      button.dataset.supportAssignTask === assignmentRestoreTaskId && button.getClientRects().length);
    const target = assignmentTrigger?.isConnected && assignmentTrigger.getClientRects().length ? assignmentTrigger : fallback;
    target?.focus({ preventScroll: true });
  });
  assignmentDialog.addEventListener("submit", event => {
    const form = event.target.closest("[data-assignment-command]");
    if (!form) return;
    event.preventDefault();
    if (!syncAssignmentIdentity()) return;
    assignmentController.assign(Object.fromEntries(new FormData(form)));
  });
  assignmentDialog.addEventListener("click", event => {
    if (!syncAssignmentIdentity()) return;
    if (event.target.closest("[data-assignment-refresh]")) {
      const state = assignmentController.getState();
      if (state.taskId) assignmentController.openAssignmentTask(state.taskId);
    }
    if (event.target.closest("[data-assignment-reconcile]")) assignmentController.reconcileAssignment();
    if (event.target.closest("[data-assignment-resume]")) assignmentController.resumeAssignment();
  });
  supportPortal.addEventListener("click", event => {
    const button = event.target.closest("[data-support-assign-task]");
    if (!button || button.disabled || !freshOperations() || !verifiedSupportAccess.isAdmin) return;
    const taskId = button.dataset.supportAssignTask;
    const personal = personalTasks.find(row => String(row.erpTaskId || row.id) === taskId);
    const row = adminAssignmentTasks.find(row => String(row.erpTaskId || row.id) === taskId) ||
      supportTasks.find(row => String(row.erpTaskId || row.id) === taskId) || personal;
    if (!row || !supportTaskAssignmentAction(row, { isAdmin: true,
      actionable: row === personal ? supportTaskCatalogActionable(supportMyTaskCatalog(personalTaskOverview)) : true,
      knownAssigned: row === personal })) return;
    event.preventDefault();
    if (!syncAssignmentIdentity()) return;
    assignmentTrigger = button; assignmentRestoreTaskId = taskId; assignmentFocusPending = true;
    const state = assignmentController.getState(), pending = state.assignmentCommand;
    const blocked = state.busy || pending && !["VERIFIED", "CANCELLED"].includes(pending.state) && pending.taskId !== taskId;
    assignmentNotice.hidden = !blocked;
    assignmentNotice.textContent = blocked
      ? "Finish verifying the current task assignment before opening another task." : "";
    if (!assignmentDialog.open) assignmentDialog.showModal();
    if (!blocked) assignmentController.openAssignmentTask(taskId);
  });
  // Status changes have their own versioned request lifecycle and survive Task access loss.
  const taskStatusDialog = document.createElement("dialog");
  taskStatusDialog.className = "support-assignment-dialog";
  taskStatusDialog.dataset.supportTaskStatusDialog = "";
  taskStatusDialog.setAttribute("aria-labelledby", "support-task-status-title");
  taskStatusDialog.innerHTML = '<header class="support-assignment-dialog__header"><h2 id="support-task-status-title">Change task status</h2>' +
    '<button type="button" class="sp-plain-btn" data-support-task-status-close>Close</button></header><div data-support-task-status-body></div>';
  supportPortal.append(taskStatusDialog);
  const taskStatusBody = taskStatusDialog.querySelector("[data-support-task-status-body]");
  const taskStatusRecovery = document.createElement("section");
  taskStatusRecovery.className = "support-task-status-recovery";
  taskStatusRecovery.dataset.supportTaskStatusRecovery = "";
  taskStatusRecovery.hidden = true; storageNotice.after(taskStatusRecovery);
  let taskStatusTrigger = null, taskStatusFocusPending = false;
  const statusTaskId = task => String(task?.erpTaskId || task?.id || "");
  const freshTaskStatus = () => freshOperations() && verifiedSupportAccess.canChangeTaskStatus;
  const syncTaskStatusScopeControls = ({ includeTaskCards = true } = {}) => {
    // Conversation controls use the single combined scope lock below. These baselines
    // apply only to other row surfaces, which never receive the conversation lock.
    if (includeTaskCards) setTaskScopeReady(taskScopeReady, { syncStatusRows: false });
    for (const control of supportPortal.querySelectorAll("[data-status-scope-disabled]")) {
      if (!statusScopeUncertain.has(control.dataset.statusScopeTask)) {
        control.disabled = control.dataset.statusScopeDisabled === "true";
        delete control.dataset.statusScopeDisabled; delete control.dataset.statusScopeTask;
      }
    }
    for (const id of statusScopeUncertain) {
      const containers = [...supportPortal.querySelectorAll("[data-assignee-task-row]")]
        .filter(node => node.dataset.assigneeTaskRow === id);
      for (const button of supportPortal.querySelectorAll("[data-support-status-task], [data-admin-open-task], [data-staff-open-task]")) {
        if (!button.closest("[data-task-card]") && (button.dataset.supportStatusTask || button.dataset.adminOpenTask || button.dataset.staffOpenTask) === id)
          containers.push(button.closest("tr, .support-admin-personal-row, .sp-activity-item") || button);
      }
      for (const container of containers) for (const control of container.matches("button") ? [container] : container.querySelectorAll("button,input,select,textarea")) {
        if (!Object.hasOwn(control.dataset, "statusScopeDisabled")) control.dataset.statusScopeDisabled = String(control.disabled);
        control.dataset.statusScopeTask = id; control.disabled = true;
      }
    }
  };
  const refreshStatusWorkspace = () => {
    if (!freshTaskStatus()) return;
    void loadSupportOverview({ silent: true, force: true });
  };
  const removeStatusTaskAccess = taskId => {
    statusScopeUncertain.delete(taskId);
    taskReplyDrafts.delete(taskId); taskThreadRequests.get(taskId)?.cancellation.abort(); taskThreadRequests.delete(taskId);
    supportTasks = supportTasks.filter(task => statusTaskId(task) !== taskId);
    adminAssignmentTasks = adminAssignmentTasks.filter(task => statusTaskId(task) !== taskId);
    personalTasks = personalTasks.filter(task => statusTaskId(task) !== taskId);
    if (personalTaskOverview) personalTaskOverview = { ...personalTaskOverview, tasks: personalTasks,
      ...(personalTaskOverview.catalog ? { catalog: { ...personalTaskOverview.catalog,
        tasks: (personalTaskOverview.catalog.tasks || []).filter(task => statusTaskId(task) !== taskId) } } : {}) };
    for (const card of tasksList?.querySelectorAll("[data-task-card]") || []) if (card.dataset.taskCard === taskId) card.remove();
    for (const button of adminPanel.querySelectorAll("[data-admin-open-task]")) if (button.dataset.adminOpenTask === taskId)
      (button.closest("tr, .support-admin-personal-row, .sp-activity-item") || button).remove();
    renderPersonalTasks(); renderAssigneeInsights(); updateTaskFilterCounts(); applyTaskVisibility();
    refreshStatusWorkspace();
  };
  const taskStatusController = createSupportTaskStatusController({
    request: (path, options = {}) => {
      if (!freshTaskStatus() || options.sessionToken !== verifiedSessionToken)
        throw Object.assign(new Error("Your current staff status permission must be verified."), { status: 403 });
      return apiJsonRequest(path, { ...options, auth: true, allowPhpFallback: false });
    },
    onChange: (state, meta = {}) => {
      const allowed = freshTaskStatus() && state.authorized;
      taskStatusRecovery.hidden = !allowed;
      if (!allowed) {
        taskStatusBody.replaceChildren(); taskStatusRecovery.replaceChildren(); taskStatusDialog.dataset.taskId = "";
        taskStatusFocusPending = false; if (taskStatusDialog.open) taskStatusDialog.close(); return;
      }
      const expanded = taskStatusRecovery.querySelector("details")?.open;
      const recoveryFocus = taskStatusRecovery.contains(document.activeElement) ? document.activeElement : null;
      const receiptFocus = recoveryFocus?.dataset.taskStatusReceipt;
      const recoveryAction = recoveryFocus?.hasAttribute("data-task-status-history-more") ? "data-task-status-history-more" :
        recoveryFocus?.hasAttribute("data-task-status-history-refresh") ? "data-task-status-history-refresh" : "";
      taskStatusRecovery.innerHTML = renderSupportTaskStatusRecovery(state);
      if (expanded) taskStatusRecovery.querySelector("details").open = true;
      if (recoveryFocus) {
        const next = receiptFocus ? [...taskStatusRecovery.querySelectorAll("[data-task-status-receipt]")].find(node => node.dataset.taskStatusReceipt === receiptFocus) :
          recoveryAction ? taskStatusRecovery.querySelector("[" + recoveryAction + "]") : taskStatusRecovery.querySelector("summary");
        next?.focus({ preventScroll: true });
      }
      if (meta.recoveryOnly) return;
      taskStatusDialog.dataset.taskId = state.taskId;
      if (state.snapshot && !state.command && state.scopeReady && !state.taskDenied) {
        statusScopeUncertain.delete(state.taskId); syncTaskStatusScopeControls();
      }
      if (meta.selectionOnly && taskStatusBody.querySelector("[data-task-status-command]")) {
        taskStatusBody.querySelector("[data-task-status-command] button[type=submit]").disabled = !state.canSave;
        return;
      }
      const focused = taskStatusBody.contains(document.activeElement) ? document.activeElement : null;
      const focusName = focused?.name;
      taskStatusBody.innerHTML = renderSupportTaskStatusDialog(state);
      if (taskStatusDialog.open && !state.busy) {
        if (taskStatusFocusPending || focusName) {
          const next = taskStatusBody.querySelector('[name="status"]:not(:disabled)') ||
            taskStatusBody.querySelector("[data-task-status-check]:not(:disabled)") || taskStatusBody.querySelector("[data-task-status-reload]:not(:disabled)");
          next?.focus({ preventScroll: true }); taskStatusFocusPending = false;
        }
      }
    },
    onAccessLost: error => { if (freshOperations()) handleSupportAccessLost(error, "Your status-change permissions changed. Verifying your workspace."); },
    onTaskAccessLost: removeStatusTaskAccess,
    onTaskScopeUnknown: taskId => { statusScopeUncertain.add(taskId); syncTaskStatusScopeControls(); refreshStatusWorkspace(); },
    onSettled: () => {
      if (!freshTaskStatus()) return;
      refreshStatusWorkspace();
      if (operationsController.getState().time) void operationsController.refreshTime();
    },
  });
  const syncTaskStatusIdentity = () => {
    const allowed = freshTaskStatus(), previously = taskStatusController.getState();
    const ready = taskStatusController.setIdentity(allowed ? verifiedSupportUser : null, allowed ? verifiedSessionToken : "");
    if (ready && !previously.authorized && !taskStatusController.getState().recoveryBusy) void taskStatusController.loadRecovery();
    return ready;
  };
  taskStatusDialog.querySelector("[data-support-task-status-close]").addEventListener("click", () => taskStatusDialog.close());
  taskStatusDialog.addEventListener("close", () => {
    taskStatusFocusPending = false; if (!freshTaskStatus()) return;
    const id = taskStatusDialog.dataset.taskId;
    const fallback = [...supportPortal.querySelectorAll("[data-support-status-task]")].find(button =>
      button.dataset.supportStatusTask === id && !button.disabled && button.getClientRects().length);
    const target = taskStatusTrigger?.isConnected && !taskStatusTrigger.disabled && taskStatusTrigger.getClientRects().length ? taskStatusTrigger :
      fallback || taskStatusRecovery.querySelector("summary");
    target?.focus({ preventScroll: true });
  });
  taskStatusDialog.addEventListener("change", event => {
    if (event.target.name === "status" && syncTaskStatusIdentity()) taskStatusController.selectStatus(event.target.value);
  });
  taskStatusDialog.addEventListener("submit", event => {
    if (!event.target.matches("[data-task-status-command]")) return;
    event.preventDefault(); if (syncTaskStatusIdentity()) void taskStatusController.save();
  });
  taskStatusDialog.addEventListener("click", event => {
    if (!syncTaskStatusIdentity()) return;
    const check = event.target.closest("[data-task-status-check]");
    if (check && !check.disabled) void taskStatusController.checkResult(check.dataset.taskStatusCheck);
    if (event.target.closest("[data-task-status-reload]:not(:disabled)")) {
      taskStatusFocusPending = true; void taskStatusController.openTask(taskStatusController.getState().taskId);
    }
  });
  taskStatusRecovery.addEventListener("click", event => {
    if (!syncTaskStatusIdentity()) return;
    if (event.target.closest("[data-task-status-history-refresh]:not(:disabled)")) void taskStatusController.loadRecovery();
    if (event.target.closest("[data-task-status-history-more]:not(:disabled)")) void taskStatusController.loadRecovery({ more: true });
    const button = event.target.closest("[data-task-status-receipt]:not(:disabled)");
    if (button) {
      taskStatusTrigger = button; taskStatusFocusPending = true;
      if (!taskStatusDialog.open) taskStatusDialog.showModal();
      void taskStatusController.checkResult(button.dataset.taskStatusReceipt);
    }
  });
  supportPortal.addEventListener("click", event => {
    const button = event.target.closest("[data-support-status-task]");
    if (!button || button.disabled || !freshTaskStatus()) return;
    const taskId = button.dataset.supportStatusTask;
    const catalog = supportMyTaskCatalog(personalTaskOverview), inCard = Boolean(button.closest("[data-task-card]"));
    const personalSurface = Boolean(button.closest('[data-support-view="my-tasks"], .support-admin-personal-row'));
    const row = personalSurface ? personalTasks.find(task => statusTaskId(task) === taskId) :
      inCard ? supportTasks.find(task => statusTaskId(task) === taskId) : adminAssignmentTasks.find(task => statusTaskId(task) === taskId);
    const actionable = !statusScopeUncertain.has(taskId) && (personalSurface ? !personalTaskLoading && !personalTaskError &&
      supportTaskCatalogActionable(catalog) && catalog.erpSite === verifiedSupportUser.erpSite && catalog.erpUser === verifiedSupportUser.erpUser :
      inCard ? taskScopeReady : verifiedSupportAccess.isAdmin);
    if (!supportTaskStatusAction(row, { identity: verifiedSupportUser, actionable })) return;
    event.preventDefault(); if (!syncTaskStatusIdentity()) return;
    taskStatusTrigger = button; taskStatusFocusPending = true;
    if (!taskStatusDialog.open) taskStatusDialog.showModal();
    if (!taskStatusController.getState().busy) void taskStatusController.openTask(taskId);
  });
  const timeFormKinds = { "data-time-start": "SINGLE", "data-time-shared-start": "SHARED",
    "data-time-independent-start": "INDEPENDENT", "data-time-manual-save": "MANUAL" };
  const timeFormValues = (form, changedField = "") => {
    const kind = Object.entries(timeFormKinds).find(([attribute]) => form.hasAttribute(attribute))?.[1];
    const previous = operationsController.getState().timeDrafts?.[kind] || {};
    const data = new FormData(form), values = Object.fromEntries(data), weights = { ...(previous.weights || {}) };
    for (const field of form.elements) if (field.name?.startsWith("weight:") && !field.disabled) weights[field.name.slice(7)] = field.value;
    if (form.elements.taskIds) {
      const choices = new Set([...form.elements.taskIds.options].map(option => option.value));
      const ids = data.getAll("taskIds");
      if (changedField !== "taskIds") for (const row of previous.tasks || []) if (!choices.has(row.taskId) && !ids.includes(row.taskId)) ids.push(row.taskId);
      values.tasks = ids.map(taskId => ({ taskId, weight: weights[taskId] ?? "1" }));
      values.weights = weights;
    }
    if (form.elements.taskId && changedField !== "taskId" && previous.taskId &&
        ![...form.elements.taskId.options].some(option => option.value === previous.taskId)) values.taskId = previous.taskId;
    if (form.elements.activity && changedField !== "activity" && previous.activity &&
        ![...form.elements.activity.options].some(option => option.value === previous.activity)) values.activity = previous.activity;
    return { kind, values };
  };
  const captureTimeDrafts = changed => {
    if (!freshOperations() || !verifiedSupportAccess.canRecordTime) return;
    for (const form of operationViews.time.querySelectorAll("form")) {
      if (![...form.elements].some(field => field.name && !field.disabled)) continue;
      const { kind, values } = timeFormValues(form, changed?.form === form ? changed.name : "");
      if (kind) operationsController.setTimeDraft(kind, values);
    }
  };
  operationViews.time.addEventListener("input", event => captureTimeDrafts(event.target));
  operationViews.time.addEventListener("change", event => captureTimeDrafts(event.target));
  operationViews.time.addEventListener("submit", event => {
    if (!event.target.matches("[data-time-start], [data-time-shared-start], [data-time-independent-start], [data-time-manual-save]")) return;
    event.preventDefault(); if (!syncOperationsIdentity() || !verifiedSupportAccess.canRecordTime) return;
    captureTimeDrafts();
    const { values } = timeFormValues(event.target);
    if (event.target.matches("[data-time-start]")) operationsController.startTime(operationsController.getState().startCommand?.input || values);
    else if (event.target.matches("[data-time-independent-start]")) operationsController.startIndependent(values);
    else {
      if (event.target.matches("[data-time-shared-start]")) operationsController.startShared(values);
      else operationsController.saveManual(values);
    }
  });
  operationViews.time.addEventListener("click", event => {
    captureTimeDrafts();
    if (!syncOperationsIdentity() || !verifiedSupportAccess.canRecordTime) return;
    if (event.target.closest("[data-time-refresh]")) operationsController.loadTime();
    const button = event.target.closest("[data-time-action]");
    if (button && !button.disabled) operationsController.timerAction(button.dataset.timeId, button.dataset.timeAction);
    const multi = event.target.closest("[data-multi-action]");
    if (multi && !multi.disabled) operationsController.multiAction(multi.dataset.multiKind, multi.dataset.multiId, multi.dataset.multiAction);
    const retryMulti = event.target.closest("[data-time-multi-retry]");
    if (retryMulti && !retryMulti.disabled) operationsController.retryMulti(retryMulti.dataset.timeMultiRetry);
  });

  const reportsView = document.createElement("section");
  reportsView.className = "support-view"; reportsView.dataset.supportView = "reports"; reportsView.hidden = true;
  supportViews[0]?.parentElement?.append(reportsView); supportViews.push(reportsView);
  const reportsNav = devPulseNav.querySelector('[data-support-tab="reports"]');
  const saveCurrentSupportDownload = async ({ blob, bytes, fileName, mimeType, sha256, signal } = {}) => {
    const token = verifiedSessionToken, generation = clientDraftGeneration;
    const cancellation = new AbortController();
    const abort = () => cancellation.abort();
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    supportDownloadControllers.add(cancellation);
    const current = () => {
      if (!token || generation !== clientDraftGeneration || token !== verifiedSessionToken ||
          token !== getStoredAuthToken() || cancellation.signal.aborted)
        throw new DOMException("The download session changed.", "AbortError");
    };
    try {
      current();
      const content = blob ? await blob.arrayBuffer() : bytes;
      current();
      const result = await saveSupportDownload({ bytes: content, mimeType: mimeType || blob?.type || "application/octet-stream",
        fileName, ...(sha256 ? { sha256 } : {}), signal: cancellation.signal }, window);
      current(); return result;
    } finally { signal?.removeEventListener("abort", abort); supportDownloadControllers.delete(cancellation); }
  };
  const downloadStatus = result => result?.state === "saved" ? "File saved." : result?.state === "canceled"
    ? "Download cancelled." : "Download requested. Check your browser downloads.";
  const reportsController = createSupportReportsController({
    request: (path, options = {}) => apiJsonRequest(path, { ...options, auth: true, allowPhpFallback: false }),
    download: async (path, payload) => {
      if (!freshOperations() || !verifiedSupportAccess.canRecordTime) throw Object.assign(new Error("Report session changed."), { status: 403 });
      const response = await fetch(apiBaseUrl + path, { method: "POST", credentials: "include",
        headers: { "content-type": "application/json", authorization: "Bearer " + verifiedSessionToken }, body: JSON.stringify(payload) });
      if (!response.ok) {
        const value = await response.json().catch(() => ({}));
        throw Object.assign(new Error(value.error || "Report export is unavailable."), { status: response.status });
      }
      const expected = payload.format === "PDF" ? "application/pdf" : "text/csv";
      if (!String(response.headers.get("content-type") || "").startsWith(expected)) throw new Error("The report file type could not be verified.");
      return { blob: await response.blob(), reportHash: response.headers.get("x-support-report-hash") };
    },
    onChange: state => {
      const allowed = freshOperations() && verifiedSupportAccess.canRecordTime && state.authorized;
      reportsNav.hidden = !allowed; reportsView.innerHTML = allowed ? renderSupportReports(state) : "";
      if (!allowed) reportsView.hidden = true;
    },
    onAccessLost: error => {
      handleSupportAccessLost(error, "Report permissions changed. Refreshing your workspace.");
    },
    onDownload: async (blob, fileName) => {
      const result = await saveCurrentSupportDownload({ blob, fileName });
      setAlert(downloadStatus(result));
      return result;
    },
  });
  const syncReportIdentity = () => reportsController.setIdentity(
    freshOperations() ? verifiedSupportUser : null, freshOperations() ? verifiedSessionToken : "");
  reportsView.addEventListener("submit", event => {
    if (!event.target.matches("[data-time-report-query]")) return;
    event.preventDefault(); if (!syncReportIdentity()) return;
    reportsController.query(Object.fromEntries(new FormData(event.target)));
  });
  reportsView.addEventListener("click", event => {
    if (!syncReportIdentity()) return;
    if (event.target.closest("[data-time-report-refresh]")) reportsController.load();
    const button = event.target.closest("[data-time-report-export]");
    if (button && !button.disabled) reportsController.exportReport(button.dataset.timeReportExport);
  });

  const commandView = document.createElement("section");
  commandView.className = "support-view"; commandView.dataset.supportView = "assistant"; commandView.hidden = true;
  supportViews[0]?.parentElement?.append(commandView); supportViews.push(commandView);
  const commandNav = devPulseNav.querySelector('[data-support-tab="assistant"]');
  const commandController = createSupportCommandController({
    request: (path, options = {}) => apiJsonRequest(path, { ...options, auth: true, allowPhpFallback: false }),
    onChange: state => {
      const allowed = freshOperations() && verifiedSupportAccess.canRecordTime && state.authorized;
      const focused = commandView.contains(document.activeElement) ? document.activeElement : null;
      const focusName = focused?.name, focusRecovery = Boolean(focused?.closest("[data-support-command-recovery-form]"));
      const selection = focused && ["text", "requestId"].includes(focusName) ? [focused.selectionStart, focused.selectionEnd, focused.selectionDirection] : null;
      commandNav.hidden = !allowed; commandView.innerHTML = allowed ? renderSupportCommands(state) : "";
      if (!allowed) commandView.hidden = true;
      else if (["text", "language", "requestId"].includes(focusName)) {
        const form = commandView.querySelector(focusRecovery ? "[data-support-command-recovery-form]" : "[data-support-command-form]");
        const next = form?.elements[focusName];
        if (next && !next.disabled) { next.focus({ preventScroll: true }); if (selection) next.setSelectionRange(...selection); }
      }
    },
    onAccessLost: error => {
      handleSupportAccessLost(error, "Assistant permissions changed. Refreshing your workspace.");
    },
    onResult: receipt => {
      if (receipt.plan?.action === "REPORT") {
        syncReportIdentity();
        if (reportsController.acceptReport(receipt.result)) activateSupportTab("reports");
      } else {
        personalTotals.invalidate();
        loadSupportOverview({ silent: true, force: true });
        if (syncOperationsIdentity()) operationsController.loadTime();
      }
    },
  });
  const speechEvents = {
    onState: value => commandController.recording(value),
    onError: text => commandController.speechError(text),
    onText: (text, stoppedByOwner) => {
      if (activeSupportTabName !== "assistant" || document.hidden || !freshOperations() || !verifiedSupportAccess.canRecordTime) return;
      if (commandController.setText(text, "voice") && stoppedByOwner) commandController.interpret(text, "voice");
    },
  };
  const browserSpeech = createSupportSpeechCapture({ Recognition: window.SpeechRecognition || window.webkitSpeechRecognition, ...speechEvents });
  const offlineSpeech = createSupportOfflineSpeechCapture({ browser: window, ...speechEvents,
    request: async (path, options = {}) => {
      if (!freshOperations() || !verifiedSupportAccess.canRecordTime ||
          !["/api/support/speech", "/api/support/speech/transcribe"].includes(path)) {
        throw Object.assign(new Error("The Support speech session changed."), { status: 403 });
      }
      const token = verifiedSessionToken, user = verifiedSupportUser.erpUser, site = verifiedSupportUser.erpSite;
      const response = await fetch(apiBaseUrl + path, { method: options.method || "GET", credentials: "include",
        headers: { ...options.headers, authorization: "Bearer " + token },
        ...(options.body ? { body: options.body } : {}), signal: options.signal });
      const value = await response.json().catch(() => ({}));
      if (!response.ok) throw Object.assign(new Error(value.error || "Speech recognition is unavailable. Use text."), { status: response.status });
      if (!freshOperations() || token !== verifiedSessionToken || user !== verifiedSupportUser.erpUser || site !== verifiedSupportUser.erpSite) {
        throw Object.assign(new Error("The Support speech session changed."), { status: 403 });
      }
      return value;
    } });
  const commandSpeech = browserSpeech.supported ? browserSpeech : offlineSpeech;
  let speechIdentityKey = "", speechIdentityGeneration = 0;
  const syncCommandIdentity = () => {
    const allowed = commandController.setIdentity(freshOperations() ? verifiedSupportUser : null,
      freshOperations() ? verifiedSessionToken : "");
    const key = allowed ? JSON.stringify([verifiedSupportUser.erpSite, verifiedSupportUser.erpUser,
      verifiedSessionToken, verifiedSupportUser.roles, verifiedSupportUser.capabilities, verifiedSupportUser.externalTimeTracking]) : "";
    if (key !== speechIdentityKey) { commandSpeech.abort(); speechIdentityGeneration++; speechIdentityKey = key; }
    offlineSpeech.setIdentity(allowed ? verifiedSupportUser : null, allowed ? String(speechIdentityGeneration) : "");
    return allowed;
  };
  commandView.addEventListener("submit", event => {
    if (event.target.matches("[data-support-command-recovery-form]")) {
      event.preventDefault(); if (!syncCommandIdentity()) return;
      commandController.recoverRequest(String(new FormData(event.target).get("requestId") || ""));
      return;
    }
    if (!event.target.matches("[data-support-command-form]")) return;
    event.preventDefault(); if (!syncCommandIdentity()) return;
    const text = String(new FormData(event.target).get("text") || "");
    commandController.interpret(text, commandController.getState().channel);
  });
  commandView.addEventListener("input", event => {
    if (!freshOperations() || !verifiedSupportAccess.canRecordTime) return;
    if (event.target.name === "text" && event.target.closest("[data-support-command-form]"))
      commandController.setText(event.target.value, "text", { notify: false });
    if (event.target.name === "requestId" && event.target.closest("[data-support-command-recovery-form]"))
      commandController.setRecoveryText(event.target.value);
  });
  commandView.addEventListener("change", event => {
    if (!syncCommandIdentity()) return;
    if (event.target.name === "language") commandController.language(event.target.value);
  });
  commandView.addEventListener("click", event => {
    if (!syncCommandIdentity()) return;
    const button = event.target.closest("button"); if (!button || button.disabled) return;
    if (button.hasAttribute("data-command-refresh")) commandController.load();
    if (button.hasAttribute("data-command-status")) commandController.checkStatus();
    if (button.hasAttribute("data-command-execute")) commandController.execute();
    if (button.hasAttribute("data-command-new")) { commandSpeech.abort(); commandController.newRequest(); }
    if (button.hasAttribute("data-command-mic")) commandSpeech.toggle(commandController.getState().language);
  });

  const platformView = document.createElement("section");
  platformView.className = "support-view"; platformView.dataset.supportView = "install"; platformView.hidden = true;
  supportViews[0]?.parentElement?.append(platformView); supportViews.push(platformView);
  const platformNav = devPulseNav.querySelector('[data-support-tab="install"]');
  let platformController = null, platformState = null, platformSession = "", platformGeneration = 0, platformBusy = false;
  const clearPlatform = () => {
    platformGeneration++; platformController?.dispose(); platformController = null;
    platformState = null; platformSession = ""; platformBusy = false;
    platformNav.hidden = true; platformView.hidden = true; platformView.innerHTML = "";
  };
  const syncPlatformIdentity = () => {
    if (!freshOperations() || !verifiedSupportAccess.isStaff) { clearPlatform(); return false; }
    const key = verifiedSupportUser.erpSite + "|" + verifiedSupportUser.erpUser + "|" + verifiedSessionToken;
    if (platformSession !== key) { clearPlatform(); platformSession = key; }
    platformNav.hidden = false;
    if (!platformState) platformView.innerHTML = renderSupportPlatformControls({ identity: verifiedSupportUser });
    return true;
  };
  const loadPlatforms = async () => {
    if (!syncPlatformIdentity() || platformBusy) return;
    const generation = platformGeneration; platformBusy = true;
    try {
      const state = await apiJsonRequest("/api/support/platforms", { auth: true, allowPhpFallback: false });
      if (generation !== platformGeneration || !syncPlatformIdentity() || generation !== platformGeneration) return;
      platformState = state; platformController?.dispose(); platformController = null;
      if (state.available) {
        platformController = createSupportPlatformInstallController({ identity: verifiedSupportUser, state, browser: window,
          refreshState: async () => {
            if (!syncPlatformIdentity() || generation !== platformGeneration) throw new Error("Support session changed.");
            const fresh = await apiJsonRequest("/api/support/platforms", { auth: true, allowPhpFallback: false });
            if (generation !== platformGeneration || !syncPlatformIdentity() || generation !== platformGeneration) throw new Error("Support session changed.");
            return fresh;
          } });
        platformController.prepare();
      }
      platformView.innerHTML = renderSupportPlatformControls({ identity: verifiedSupportUser, state });
    } catch (failure) {
      if (generation !== platformGeneration) return;
      const status = platformView.querySelector("[data-support-platform-status]");
      if (status) status.textContent = failure.message || "Support installation is unavailable.";
    } finally { if (generation === platformGeneration) platformBusy = false; }
  };
  platformView.addEventListener("click", async event => {
    const button = event.target.closest("[data-platform-download]");
    if (!button || button.disabled || platformBusy || !syncPlatformIdentity()) return;
    const generation = platformGeneration, session = platformSession, token = verifiedSessionToken;
    const identity = verifiedSupportUser, originalLabel = button.textContent;
    const assertCurrent = () => {
      if (generation !== platformGeneration || session !== platformSession || !freshOperations() ||
          !verifiedSupportAccess.isStaff || verifiedSessionToken !== token || getStoredAuthToken() !== token ||
          verifiedSupportUser?.erpUser !== identity.erpUser || verifiedSupportUser?.erpSite !== identity.erpSite)
        throw Object.assign(new Error("Support session changed. Sign in before downloading an app."), { status: 409 });
    };
    platformBusy = true; button.disabled = true; button.textContent = "Verifying download…";
    const status = () => platformView.querySelector("[data-support-platform-status]");
    if (status()) status().textContent = "Checking the current release and verifying your app download…";
    try {
      const fresh = await apiJsonRequest("/api/support/platforms", { auth: true, allowPhpFallback: false });
      assertCurrent();
      const result = await downloadSupportPlatformPackage({
        identity, state: fresh, id: button.dataset.platformDownload,
        fetchPackage: async path => {
          assertCurrent();
          const url = new URL(apiBaseUrl + path, window.location.origin);
          if (url.origin !== window.location.origin || url.pathname !== path || url.search || url.hash)
            throw new Error("App downloads must use this Support Portal's authenticated connection.");
          const response = await fetch(url.href, { method: "GET", credentials: "same-origin",
            cache: "no-store", redirect: "error", headers: { Authorization: "Bearer " + token } });
          assertCurrent();
          return response;
        },
        onDownload: async (blob, fileName, sha256) => {
          assertCurrent();
          const saved = await saveCurrentSupportDownload({ blob, fileName, sha256 });
          assertCurrent(); return saved;
        },
      });
      assertCurrent();
      platformState = fresh;
      if (status()) status().textContent = result.fileName + " was verified. " + downloadStatus({ state: result.saveState });
    } catch (failure) {
      if (generation !== platformGeneration || session !== platformSession || getStoredAuthToken() !== token) return;
      if ([401, 403].includes(failure.status)) {
        handleSupportAccessLost(failure, "App download access changed. Refreshing your workspace.");
        return;
      }
      if (status()) status().textContent = failure.message || "The app could not be verified. Please try again.";
    } finally {
      if (generation === platformGeneration) {
        platformBusy = false; button.disabled = false; button.textContent = originalLabel;
      }
    }
  });
  platformView.addEventListener("click", async event => {
    const button = event.target.closest('[data-support-platform-action="install-pwa"]');
    if (!button || button.disabled || platformBusy || !syncPlatformIdentity() || !platformController) return;
    const generation = platformGeneration; platformBusy = true; button.disabled = true;
    try {
      const result = await platformController.install({ userInitiated: true });
      if (generation !== platformGeneration || !syncPlatformIdentity() || generation !== platformGeneration) return;
      const status = platformView.querySelector("[data-support-platform-status]");
      if (status) status.textContent = result.installed ? "Support was installed on this device." :
        result.message || (result.promptAccepted ? "Installation accepted. Wait for your browser to finish." : "Installation was dismissed.");
    } catch (failure) {
      if (generation !== platformGeneration) return;
      const status = platformView.querySelector("[data-support-platform-status]");
      if (status) status.textContent = failure.message || "Support installation is unavailable.";
    } finally { if (generation === platformGeneration) { platformBusy = false; button.disabled = false; } }
  });

  const messagingView = document.createElement("section");
  messagingView.className = "support-view"; messagingView.dataset.supportView = "messaging"; messagingView.hidden = true;
  supportViews[0]?.parentElement?.append(messagingView); supportViews.push(messagingView);
  const messagingNav = devPulseNav.querySelector('[data-support-tab="messaging"]');
  const hasFreshMessagingAccess = () => Boolean(verifiedSupportAccess.isAdmin && verifiedSupportUser &&
    verifiedSessionToken && verifiedSessionToken === getStoredAuthToken());
  const messagingController = createSupportMessagingController({
    request: (path, options = {}) => apiJsonRequest(path, { ...options, auth: true, allowPhpFallback: false }),
    onChange: state => {
      if (!hasFreshMessagingAccess() || !state.authorized) {
        messagingView.innerHTML = ""; messagingView.hidden = true; messagingNav.hidden = true; return;
      }
      messagingView.innerHTML = renderSupportMessaging(state);
    },
    onAccessLost: error => {
      handleSupportAccessLost(error, "Messaging Admin access changed. Refreshing your workspace.");
    },
  });
  const syncMessagingIdentity = () => {
    const allowed = hasFreshMessagingAccess();
    messagingNav.hidden = !allowed;
    return messagingController.setIdentity(allowed ? verifiedSupportUser : null, allowed ? verifiedSessionToken : "");
  };
  supportPortal.addEventListener("click", event => {
    const button = event.target.closest("[data-staff-go]");
    const tab = button?.dataset.staffGo;
    if (!button || button.disabled || !freshOperations() || !verifiedSupportAccess.isStaff ||
        !verifiedSupportAccess.tabs.includes(tab)) return;
    event.preventDefault();
    activateSupportTab(tab);
  });
  const messagingFormValues = form => Object.fromEntries(
    ["whatsappEnabled", "emailEnabled", "workerEnabled"].map(name => [name, form.elements.namedItem(name)?.checked === true]));
  messagingView.addEventListener("click", event => {
    if (!event.target.closest("[data-messaging-refresh]") || !syncMessagingIdentity()) return;
    messagingController.load();
  });
  messagingView.addEventListener("change", event => {
    const form = event.target.closest("[data-messaging-settings-form]");
    if (!form || !syncMessagingIdentity() ||
        !["whatsappEnabled", "emailEnabled", "workerEnabled"].includes(event.target.name)) return;
    const name = event.target.name;
    if (messagingController.change(messagingFormValues(form))) messagingView.querySelector('[name="' + name + '"]')?.focus();
  });
  messagingView.addEventListener("submit", event => {
    const form = event.target.closest("[data-messaging-settings-form]");
    if (!form) return;
    event.preventDefault();
    if (syncMessagingIdentity()) messagingController.save(messagingFormValues(form));
  });

  const originalTaskHeading = supportPortal.querySelector('[data-support-view="tasks"] h3')?.textContent || "Tasks";
  const accountEyebrow = supportPortal.querySelector('.support-account-card .eyebrow');
  const originalAccountEyebrow = accountEyebrow?.textContent || "Customer workspace";


  const sanitizePortalText = (value) =>
    String(value ?? "")
      .replace(/odoo\s*bot/gi, "ABiT Team")
      .replace(/\bodoo\b/gi, "ERP");

  const escapeText = (value) =>
    sanitizePortalText(value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");

  const formatDate = value => supportDateLabel(value);

  const formatSyncTime = (value) => {
    const date = value ? new Date(value) : new Date();
    if (Number.isNaN(date.getTime())) {
      return "";
    }
    return new Intl.DateTimeFormat(undefined, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }).format(date);
  };

  const formatActivityTime = (value) => {
    if (!value) return "";
    const normalized = String(value).includes("T") ? value : String(value).replace(" ", "T");
    const date = new Date(normalized);
    if (Number.isNaN(date.getTime())) return "";
    return new Intl.DateTimeFormat(undefined, {
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }).format(date);
  };

  const setAlert = (message, isError = false, source = "action") => {
    if (!alertBox) {
      return;
    }
    alertBox.textContent = message;
    alertBox.hidden = !message;
    alertBox.dataset.supportAlertSource = source;
    alertBox.setAttribute("role", isError ? "alert" : "status");
    alertBox.setAttribute("aria-live", isError ? "assertive" : "polite");
    alertBox.classList.toggle("is-error", isError);
  };

  const setStaffRefreshStatus = feedback => {
    staffRefreshStatus.replaceChildren();
    staffRefreshStatus.hidden = !feedback;
    if (!feedback) return;
    const copy = document.createElement("div"), message = document.createElement("p");
    message.textContent = feedback.message;
    copy.append(message);
    const details = document.createElement("details"), summary = document.createElement("summary"), diagnostic = document.createElement("p");
    summary.textContent = "Connection details";
    diagnostic.textContent = feedback.diagnostic;
    details.append(summary, diagnostic); copy.append(details);
    const retry = document.createElement("button");
    retry.type = "button"; retry.className = "sp-plain-btn"; retry.textContent = "Retry refresh";
    retry.addEventListener("click", () => loadSupportOverview({ refreshTotals: true }));
    staffRefreshStatus.append(copy, retry);
  };

  const setAuthFeedback = (message, isError = false) => {
    if (!authFeedback) {
      return;
    }
    authFeedback.textContent = message;
    authFeedback.classList.toggle("is-error", isError);
  };

  const setAuthStatus = (message, isError = false) => {
    if (!authStatus) {
      return;
    }
    authStatus.textContent = message;
    authStatus.classList.toggle("is-error", isError);
  };

  const persistSupportUser = (user) => {
    if (user?.sessionToken) {
      browserStorage.setItem(authStorageKey, JSON.stringify(user));
    } else {
      browserStorage.removeItem(authStorageKey);
    }
    setAuthNavigation(user);
    updateStorageNotice();
    window.dispatchEvent(new CustomEvent("abit-auth-change", { detail: user || null }));
  };

  const setSupportVisibility = (isSignedIn) => {
    if (signedOutShell) signedOutShell.hidden = isSignedIn;
    if (signedInShell) signedInShell.hidden = !isSignedIn;
    document.documentElement.classList.toggle("support-authenticated", isSignedIn);
  };


  const setSupportAuthState = (phase, message = "") => {
    supportPortal.dataset.supportAuthState = phase;
    delete document.documentElement.dataset.supportAuthBootstrap;
    const loading = phase === "checking" || phase === "signing-in";
    const pending = loading || phase === "retry";
    if (authProgressTimer !== null) window.clearTimeout(authProgressTimer);
    authProgressTimer = null;
    if (!loading) authProgressStartedAt = null;
    else if (authProgressStartedAt === null) authProgressStartedAt = performance.now();
    if (authPending) {
      authPending.hidden = !pending;
      // Keep the live status outside a busy region so delayed-service messages
      // are announced while loading, rather than queued until it disappears.
      authPending.removeAttribute("aria-busy");
      delete authPending.dataset.supportAuthSlow;
    }
    authPendingShell?.setAttribute("aria-busy", loading ? "true" : "false");
    if (pending) {
      // A neutral dashboard skeleton is painted immediately, before credentials
      // return. Real data, roles and actions remain hidden until server verification.
      if (signedOutShell) signedOutShell.hidden = true;
      if (signedInShell) signedInShell.hidden = true;
      document.documentElement.classList.remove("support-authenticated");
    } else setSupportVisibility(phase === "authenticated");
    if (authPendingTitle) authPendingTitle.textContent = phase === "retry"
      ? "Your dashboard could not be loaded" : "Loading your dashboard";
    if (authPendingMessage) authPendingMessage.textContent = message || (phase === "signing-in"
      ? "Signing you in securely. Your dashboard will appear here."
      : phase === "retry" ? "Your saved session has been retained. Retry loading your dashboard."
        : "Verifying your access and loading your dashboard.");
    if (loading) {
      const markSlow = () => {
        if (!["checking", "signing-in"].includes(supportPortal.dataset.supportAuthState)) return;
        if (authPending) authPending.dataset.supportAuthSlow = "true";
        if (authPendingMessage) authPendingMessage.textContent =
          "This is taking longer than usual. Your dashboard will appear automatically when verification finishes.";
        authProgressTimer = null;
      };
      const remaining = 5_000 - (performance.now() - authProgressStartedAt);
      if (remaining <= 0) markSlow();
      else authProgressTimer = window.setTimeout(markSlow, remaining);
    }
    if (authRetryButton) authRetryButton.hidden = phase !== "retry";
    const submit = loginForm?.querySelector('button[type="submit"]');
    if (submit) submit.disabled = loading || loginForm?.dataset.supportLoginReady !== "true";
    if (phase === "signing-in") authPendingTitle?.focus({ preventScroll: true });
  };

  const syncSupportWorkspaceRoute = (user) => {
    const clientCode = String(user?.clientCode || "").trim();
    const requested = parseSupportWorkspaceRoute(window.location.hash);
    const expectedHash = supportWorkspaceHash(clientCode,
      verifiedSupportAccess.isStaff ? requested.tab || activeSupportTabName : "");
    const requestedCode = requested.code;

    if (clientCode && requestedCode.toLowerCase() !== clientCode.toLowerCase()) {
      window.history.replaceState(
        null,
        "",
        `${window.location.pathname}${window.location.search}${expectedHash}`
      );
      return;
    }

    if (isDedicatedSupportHost && !window.location.hash.startsWith("#support-portal")) {
      window.history.replaceState(
        null,
        "",
        `${window.location.pathname}${window.location.search}${expectedHash}`
      );
    }
  };

  const activateSupportTab = (tabName = "dashboard", { preserveMenuExpansion = false, historyMode = "push", scrollToTop = true } = {}) => {
    const applicationAccess = syncApplicationIdentity();
    syncInternalIdentity();
    syncOperationsIdentity();
    syncReportIdentity();
    syncCommandIdentity();
    syncPlatformIdentity();
    syncMessagingIdentity();
    const permittedTab = tabName === "applications" && applicationAccess
      ? "applications" : supportTabFor(verifiedSupportAccess, tabName);
    const validTab = supportViews.some((view) => view.dataset.supportView === permittedTab)
      ? permittedTab : verifiedSupportAccess.defaultTab;
    const previousTab = activeSupportTabName;
    activeSupportTabName = validTab;
    if (previousTab === "assistant" && validTab !== "assistant") commandSpeech.abort();
    const assigneeTitles = { dashboard: "My Dashboard", "task-reports": "My Reports", "my-tasks": "My Tasks",
      tasks: "My Tasks", projects: "My Projects", account: "My Account", "internal-task": "New Internal Task",
      time: "My Time", reports: "My Time Reports", assistant: "Assistant", install: "App Downloads" };
    topToolbar.querySelector(".support-premium-toolbar__title strong").textContent = verifiedSupportAccess.isAdmin
      ? "Support Admin Center" : verifiedSupportAccess.kind === "Assignee"
        ? assigneeTitles[validTab] || "My Work" : "Client Support Portal";
    const toolbarSearch = topToolbar.querySelector(".support-premium-search");
    if (toolbarSearch) toolbarSearch.hidden = verifiedSupportAccess.kind === "Assignee" && validTab === "dashboard";
    supportTabButtons.forEach((button) => {
      const active = button.dataset.supportTab === validTab;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-current", active ? "page" : "false");
    });
    syncDevPulseNavigation({ revealActive: !preserveMenuExpansion });
    supportViews.forEach((view) => {
      const active = view.dataset.supportView === validTab;
      view.hidden = !active;
      view.classList.toggle("is-active", active);
    });
    if (verifiedSupportAccess.isStaff && verifiedSupportUser && verifiedSessionToken === getStoredAuthToken()) {
      const hash = supportWorkspaceHash(verifiedSupportUser.clientCode, validTab);
      if (historyMode !== "none" && window.location.hash !== hash) {
        window.history[historyMode === "replace" ? "replaceState" : "pushState"](null, "",
          window.location.pathname + window.location.search + hash);
      }
    }
    applyPremiumSearch();
    syncTimerDisplay(operationsController.getState());
    if (validTab === "time" && (!operationsController.getState().time || previousTab !== "time")) { captureTimeDrafts(); operationsController.loadTime(); }
    if (validTab === "reports" && !reportsController.getState().options) reportsController.load();
    if (validTab === "assistant" && !commandController.getState().options) commandController.load();
    if (validTab === "install" && !platformState) loadPlatforms();
    if (validTab === "messaging" && !messagingController.getState().settings) messagingController.load();
    if (validTab === "applications" && !applicationsController.getState().catalog) applicationsController.load();
    if (validTab === "internal-task" && !internalController.getState().options) internalController.load();
    if (isDedicatedSupportHost && scrollToTop) {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  };

  supportTabButtons.forEach((button) => {
    button.addEventListener("click", () => activateSupportTab(button.dataset.supportTab));
  });

  const setFormDisabled = (disabled) => {
    ticketForm
      ?.querySelectorAll("input, select, textarea, button")
      .forEach((field) => {
        field.disabled = disabled;
      });
  };

  const renderMetrics = (summary = {}) => {
    if (!metrics) {
      return;
    }
    const items = [
      ["Open tickets", summary.openTickets ?? "-"],
      ["Active projects", summary.activeProjects ?? "-"],
      ["Open tasks", summary.activeTasks ?? "-"],
      ["Blocked items", summary.blockedItems ?? "-"],
    ];
    metrics.innerHTML = items
      .map(
        ([label, value]) =>
          `<div><strong>${escapeText(value)}</strong><span>${escapeText(label)}</span></div>`
      )
      .join("");
  };

  const itemMeta = (items) =>
    `<div class="support-meta">${items
      .filter(Boolean)
      .map(([label, value, variant = ""]) => {
        const className = variant ? ` support-pill--${variant}` : "";
        return `<span class="support-pill${className}">${escapeText(label)}: ${escapeText(value)}</span>`;
      })
      .join("")}</div>`;

  const renderTickets = (tickets = []) => {
    if (ticketCount) ticketCount.textContent = String(tickets.length);
    if (!ticketsList) return;
    if (!tickets.length) {
      ticketsList.innerHTML = '<p class="support-empty">No support tickets found for this account.</p>';
      return;
    }

    ticketsList.innerHTML = tickets
      .map((ticket) => {
        const isUrgent = /urgent|high/i.test(ticket.priority || "");
        const isBlocked = /blocked/i.test(ticket.state || "");
        return `<article class="support-item">
          <h4>${escapeText(ticket.title)}</h4>
          ${itemMeta([
            ["Stage", ticket.stage],
            ["State", ticket.state, isBlocked ? "blocked" : ""],
            ["Priority", ticket.priority, isUrgent ? "urgent" : ""],
            ticket.project ? ["Project", ticket.project] : null,
          ])}
          <p>Owner: ${escapeText(ticket.owner || "ABiT Team")}</p>
          <p>Updated ${escapeText(formatDate(ticket.updatedAt) || "recently")}</p>
        </article>`;
      })
      .join("");
  };

  const renderProjectOptions = (projects = []) => {
    if (!projectSelect) return;
    const current = projectSelect.value;
    projectSelect.innerHTML =
      '<option value="">Select project</option>' +
      projects
        .map((project) => '<option value="' + escapeText(project.erpProjectId || project.id) + '">' + escapeText(project.title || project.erpProjectId || project.id) + '</option>')
        .join("");
    const validCurrent = projects.some((project) => String(project.erpProjectId || project.id) === current);
    if (validCurrent) {
      projectSelect.value = current;
    } else if (projects.length === 1) {
      projectSelect.value = String(projects[0].erpProjectId || projects[0].id || "");
    }
  };

  const renderProjects = (projects = []) => {
    if (projectCount) projectCount.textContent = String(projects.length);
    if (!projectsList) return;
    if (!projects.length) {
      projectsList.innerHTML = '<p class="support-empty">No active projects found for this account.</p>';
      return;
    }

    projectsList.innerHTML = projects
      .map(
        (project) => `<article class="support-item"${verifiedSupportAccess.isStaff
          ? ' data-project-search="' + escapeText([project.title, project.name, project.erpProjectId, project.id,
              project.company].filter(Boolean).join(" ").toLowerCase()) + '"' : ""}>
          <h4>${escapeText(project.title)}</h4>
          ${itemMeta([
            ["Stage", project.stage],
            ["Owner", project.owner],
            ["Open tasks", project.openTasks],
          ])}
          <div class="support-progress" aria-label="${escapeText(project.progress)}% complete">
            <span style="--value: ${Number(project.progress || 0)}%"></span>
          </div>
          <p>${escapeText(project.progress || 0)}% complete</p>
        </article>`
      )
      .join("") + (verifiedSupportAccess.isStaff
        ? '<p class="support-empty" data-project-search-empty hidden>No projects match your search.</p>' : "");
    if (activeSupportTabName === "projects") applyPremiumSearch();
  };

  const cleanRichText = (value = "") => {
    const source = String(value || "");
    if (!source) return "";
    const parser = new DOMParser();
    const doc = parser.parseFromString(source, "text/html");
    doc.querySelectorAll("br").forEach((node) => node.replaceWith("\n"));
    doc.querySelectorAll("p, div, li, hr").forEach((node) => {
      if (node.tagName === "LI") node.prepend("\u2022 ");
      node.append("\n");
    });
    return (doc.body.textContent || "")
      .replace(/Migration Batch:[^\n]*/gi, "")
      .replace(/ERPTask ID:[^\n]*/gi, "")
      .replace(/ERPStage:[^\n]*/gi, "")
      // DOMParser already removes markup. Encoded literal tags are user text;
      // escapeText safely renders them instead of deleting them a second time.
      .replace(verifiedSupportAccess.isStaff ? /$^/g : /<[^>]+>/g, "")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  };

  const normalizeTaskStatus = (value = "") => {
    const status = String(value || "").trim().toLowerCase();
    if (["completed", "closed", "done"].includes(status)) return "completed";
    if (["in progress", "working", "pending", "started"].includes(status)) return "in-progress";
    if (["blocked", "on hold", "hold"].includes(status)) return "blocked";
    if (["cancelled", "canceled"].includes(status)) return "cancelled";
    return "open";
  };

  const updateTaskFilterCounts = () => {
    const readable = supportTasks.filter(task => task.available !== false);
    const counts = { all: readable.length, open: 0, "in-progress": 0, completed: 0, blocked: 0, cancelled: 0 };
    readable.forEach((task) => {
      const key = normalizeTaskStatus(task.stage);
      if (Object.prototype.hasOwnProperty.call(counts, key)) counts[key] += 1;
    });
    taskFilterCounts.forEach((node) => {
      const key = node.dataset.taskFilterCount;
      node.textContent = String(counts[key] ?? 0);
    });
  };

  const rememberTaskReply = (taskId, textarea) => {
    if (!taskId || !textarea || verifiedSessionToken !== getStoredAuthToken()) return;
    const previous = taskReplyDrafts.get(taskId), text = textarea.value;
    taskReplyDrafts.set(taskId, { text, generation: clientDraftGeneration,
      version: (previous?.version || 0) + (previous?.text === text ? 0 : 1) });
  };
  const setTaskScopeReady = (ready, { syncStatusRows = true } = {}) => {
    const focused = document.activeElement;
    if (tasksList?.contains(focused) && focused.matches("[data-task-reply-form] textarea") && !focused.disabled &&
        (!ready || statusScopeUncertain.has(focused.closest("[data-task-card]")?.dataset.taskCard)))
      taskScopeFocus = { element: focused, generation: clientDraftGeneration,
        selection: [focused.selectionStart, focused.selectionEnd, focused.selectionDirection] };
    taskScopeReady = Boolean(ready);
    for (const control of tasksList?.querySelectorAll("button,input,select,textarea") || []) {
      const unknown = statusScopeUncertain.has(control.closest("[data-task-card]")?.dataset.taskCard);
      const toggle = control.hasAttribute("data-task-thread-toggle");
      const blocked = unknown || !taskScopeReady && !toggle;
      if (blocked) {
        if (!Object.hasOwn(control.dataset, "taskScopeDisabled")) control.dataset.taskScopeDisabled = String(control.disabled);
        control.disabled = true;
      } else if (Object.hasOwn(control.dataset, "taskScopeDisabled")) {
        control.disabled = control.dataset.taskScopeDisabled === "true"; delete control.dataset.taskScopeDisabled;
      }
      if (!blocked) {
        const state = taskThreadRequests.get(control.closest("[data-task-thread]")?.dataset.taskThread);
        if (state && (control.matches("[data-task-reply-form] button[type=submit]") || control.hasAttribute("data-task-conversation-retry"))) control.disabled = state.replyBusy;
        if (state && control.hasAttribute("data-task-attachments-refresh")) control.disabled = state.attachmentsLoading;
        if (state && control.hasAttribute("data-task-attachment-download")) control.disabled = state.downloading.has(control.dataset.taskAttachmentDownload);
      }
    }
    if (tasksList) tasksList.setAttribute("aria-busy", String(!taskScopeReady));
    if (syncStatusRows) syncTaskStatusScopeControls({ includeTaskCards: false });
    if (taskScopeReady && taskScopeFocus && !statusScopeUncertain.has(taskScopeFocus.element.closest("[data-task-card]")?.dataset.taskCard)) {
      const saved = taskScopeFocus; taskScopeFocus = null;
      if (saved.generation === clientDraftGeneration && saved.element.isConnected && !saved.element.disabled &&
          activeSupportTabName === "tasks" && !saved.element.closest("[data-task-card]")?.hidden &&
          (document.activeElement === document.body || document.activeElement === saved.element)) {
        saved.element.focus({ preventScroll: true }); saved.element.setSelectionRange(...saved.selection);
      }
    }
  };
  const renderTaskThread = (container, data, replyNotice = "") => {
    if (!container) return;
    const task = data?.task || {};
    const activity = Array.isArray(data?.activity) ? data.activity : [];
    const expectedDue = task.expectedDueDate ? formatDate(task.expectedDueDate) : "Not set";

    const items = activity.length
      ? activity
          .map((item) => {
            const body = cleanRichText(item.content || "");
            const isEmail = item.type === "email" || item.type === "email-log";
            const label = isEmail
              ? ("Email" + (item.direction ? " \u00b7 " + item.direction : ""))
              : (item.activityType || "Activity");
            return '<article class="support-thread-item ' + (isEmail ? "is-email" : "is-activity") + '">' +
              '<div class="support-thread-item__meta">' +
                '<span class="support-thread-kind">' + escapeText(label) + '</span>' +
                '<span>' + escapeText(item.author || "ABiT Team") + '</span>' +
                '<time>' + escapeText(verifiedSupportAccess.isStaff ? supportStaffActivityLabel(item) : formatActivityTime(item.date)) + '</time>' +
              '</div>' +
              (item.subject ? '<h5>' + escapeText(item.subject) + '</h5>' : '') +
              (body ? '<div class="support-thread-item__body">' + escapeText(body).replace(/\n/g, "<br>") + '</div>' : '') +
            '</article>';
          })
          .join("")
      : '<p class="support-empty">No activity has been recorded on this task yet.</p>';

    container.innerHTML =
      '<div class="support-thread-head">' +
        '<div><strong>Conversation &amp; activity</strong><span>Expected due: ' + escapeText(expectedDue) + '</span></div>' +
        '<span class="support-thread-status">' + escapeText(task.status || "") + '</span>' +
        '<button type="button" class="sp-plain-btn" data-task-conversation-retry>Refresh conversation</button>' +
      '</div>' +
      '<div class="support-thread-list">' + items + '</div>' +
      '<form class="support-thread-reply" data-task-reply-form data-task-id="' + escapeText(task.id || "") + '">' +
        '<label>Reply to this task<textarea name="message" rows="3" maxlength="8000" placeholder="Write your update or reply. It will be saved in ERP activity." required></textarea></label>' +
        '<div class="support-thread-reply__actions">' +
          '<span data-task-reply-feedback></span>' +
          '<button class="btn primary" type="submit">Send reply</button>' +
        '</div>' +
      '</form>';
    const textarea = container.querySelector("[data-task-reply-form] [name=message]"), draft = taskReplyDrafts.get(task.id);
    if (textarea && draft?.generation === clientDraftGeneration) textarea.value = draft.text;
    const feedback = container.querySelector("[data-task-reply-feedback]");
    if (feedback && replyNotice) { feedback.textContent = replyNotice; feedback.setAttribute("role", "status"); }
    setTaskScopeReady(taskScopeReady);
  };

  const closeTaskThreadRequests = () => {
    for (const state of taskThreadRequests.values()) state.cancellation.abort();
    taskThreadRequests.clear();
  };
  const taskRequestCurrent = state => state && !state.cancellation.signal.aborted && state.container.isConnected &&
    state.generation === clientDraftGeneration && state.token === verifiedSessionToken && state.token === getStoredAuthToken() &&
    taskThreadRequests.get(state.taskId) === state;
  const renderTaskAttachments = state => {
    if (!taskRequestCurrent(state)) return;
    const section = state.attachmentsSection;
    const list = section.querySelector("[data-task-attachment-list]");
    const feedback = section.querySelector("[data-task-attachment-feedback]");
    const refresh = section.querySelector("[data-task-attachments-refresh]");
    refresh.disabled = state.attachmentsLoading;
    section.setAttribute("aria-busy", String(state.attachmentsLoading));
    list.replaceChildren();
    feedback.textContent = state.attachmentsLoading ? "Loading attachments…" : state.attachmentError ||
      (state.attachments.length ? state.attachments.length + " attachment(s)." : "No attachments on this task.");
    feedback.setAttribute("role", state.attachmentError ? "alert" : "status");
    if (state.attachmentsLoading || state.attachmentError) { setTaskScopeReady(taskScopeReady); return; }
    for (const file of state.attachments.slice(0, state.visibleAttachmentCount)) {
      const row = document.createElement("li"), copy = document.createElement("span"), name = document.createElement("strong"), size = document.createElement("small");
      name.textContent = file.fileName;
      size.textContent = file.size ? (file.size / 1024).toFixed(1) + " KB" : "Size unavailable";
      copy.append(name, size);
      const button = document.createElement("button"); button.type = "button"; button.className = "sp-plain-btn";
      button.dataset.taskAttachmentDownload = file.id; button.textContent = "Download";
      button.setAttribute("aria-label", "Download " + file.fileName);
      row.append(copy, button); list.append(row);
    }
    if (state.visibleAttachmentCount < state.attachments.length) {
      const row = document.createElement("li"), more = document.createElement("button");
      more.type = "button"; more.className = "sp-plain-btn"; more.dataset.taskAttachmentsMore = "true";
      more.textContent = "Show more attachments"; row.append(more); list.append(row);
    }
    setTaskScopeReady(taskScopeReady);
  };
  const loadTaskAttachments = async state => {
    if (!taskRequestCurrent(state) || state.attachmentsLoading) return;
    state.attachmentsLoading = true; state.attachmentError = ""; state.attachments = []; renderTaskAttachments(state);
    try {
      const data = await apiJsonRequest(supportTaskAttachmentPath(state.taskId), {
        auth: true, sessionToken: state.token, signal: state.cancellation.signal, allowPhpFallback: false,
      });
      if (!taskRequestCurrent(state)) return;
      state.attachments = verifiedSupportTaskAttachments(data, state.taskId); state.visibleAttachmentCount = 50;
    } catch (error) {
      if (!taskRequestCurrent(state) || error?.name === "AbortError") return;
      if ([401, 403].includes(error.status)) { handleSupportAccessLost(error, "Attachment access changed. Refreshing your workspace."); return; }
      state.attachmentError = error.message || "Attachments could not be loaded. Try Refresh files.";
    } finally {
      if (taskRequestCurrent(state)) { state.attachmentsLoading = false; renderTaskAttachments(state); }
    }
  };
  const loadTaskThread = async (taskId, container, { force = false, replyNotice = "" } = {}) => {
    if (!taskScopeReady) {
      if (container?.isConnected && container.dataset.loaded !== "true")
        container.innerHTML = '<p class="support-empty" role="status">Verifying task access before loading this conversation…</p>';
      return;
    }
    if (!container?.isConnected || !taskId || !verifiedSessionToken || verifiedSessionToken !== getStoredAuthToken()) return;
    if (container.dataset.loaded === "true" && !force) return;
    rememberTaskReply(taskId, container.querySelector("[data-task-reply-form] [name=message]"));
    taskThreadRequests.get(taskId)?.cancellation.abort();
    container.innerHTML = '<section class="support-task-attachments" aria-label="Task attachments">' +
      '<div class="support-thread-head"><strong>Attachments</strong><button type="button" class="sp-plain-btn" data-task-attachments-refresh>Refresh files</button></div>' +
      '<p role="status" aria-live="polite" data-task-attachment-feedback></p><ul data-task-attachment-list></ul></section>' +
      '<div data-task-conversation><p class="support-empty">Loading conversation…</p></div>';
    const state = { taskId, container, cancellation: new AbortController(), token: verifiedSessionToken,
      generation: clientDraftGeneration, attachmentsSection: container.querySelector(".support-task-attachments"),
      attachments: [], attachmentsLoading: false, attachmentError: "", visibleAttachmentCount: 50, downloading: new Set(), replyBusy: false };
    taskThreadRequests.set(taskId, state); container.dataset.loaded = "true";
    const conversation = container.querySelector("[data-task-conversation]");
    void loadTaskAttachments(state);
    try {
      const data = await apiJsonRequest("/api/support/tasks/" + encodeURIComponent(taskId) + "/activity",
        { auth: true, sessionToken: state.token, signal: state.cancellation.signal, allowPhpFallback: false });
      if (!taskRequestCurrent(state)) return;
      if (data?.task?.id !== taskId) throw new Error("The task conversation could not be verified.");
      renderTaskThread(conversation, data, replyNotice);
    } catch (error) {
      if (!taskRequestCurrent(state) || error?.name === "AbortError") return;
      if ([401, 403].includes(error.status)) { handleSupportAccessLost(error, "Task access changed. Refreshing your workspace."); return; }
      conversation.innerHTML = '<p class="support-empty support-thread-error" role="alert">' +
        escapeText(error.message || "Conversation could not be loaded.") + '</p>' +
        '<button type="button" class="sp-plain-btn" data-task-conversation-retry>Retry conversation</button>';
    }
  };

  const renderTaskCard = task => {
      const description = cleanRichText(task.description);
      const stage = task.stage || "Open";
      const taskId = task.erpTaskId || task.id;
      const dueText = task.deadline ? formatDate(task.deadline) : "Not set";
      return '<article class="support-item support-task-card" data-task-card="' + escapeText(taskId) + '">' +
        '<div class="support-task-card__top"><div>' +
        '<span class="support-task-card__eyebrow">' + escapeText(task.company ? task.company + " · " + (task.project || "") : (task.project || "Support task")) + '</span>' +
        '<h4>' + escapeText(cleanRichText(task.title) || task.title) + '</h4></div>' +
        '<span class="support-task-status support-task-status--' + normalizeTaskStatus(stage) + '">' + escapeText(stage) + '</span></div>' +
        itemMeta([["Expected due", dueText], ["ERP Task", taskId], ["Assigned to", task.assignedTo || "Unassigned"], ["Priority", task.priority || "Medium"]]) +
        (description ? '<div class="support-task-description">' + escapeText(description).replace(/\n/g, "<br>") + '</div>' : '') +
        '<div class="support-task-card__footer">' +
        (task.completedBy ? '<span>Completed by <strong>' + escapeText(task.completedBy) + '</strong></span>' : '<span>ERP-linked task</span>') +
        '<span>Updated ' + escapeText(formatDate(task.updatedAt) || "recently") + '</span></div>' +
        '<div class="support-task-card__actions">' +
          '<button class="support-thread-toggle" type="button" data-task-thread-toggle="' + escapeText(taskId) + '" aria-expanded="false">Conversation &amp; activity</button>' +
          renderSupportTaskAssignmentAction(task, { isAdmin: freshOperations() && verifiedSupportAccess.isAdmin }) +
          renderSupportTaskStatusAction(task, { identity: freshTaskStatus() ? verifiedSupportUser : null,
            actionable: !statusScopeUncertain.has(String(taskId)) }) +
        '</div>' +
        '<section class="support-task-thread" data-task-thread="' + escapeText(taskId) + '" hidden></section>' +
      '</article>';
  };
  const applyTaskVisibility = () => {
    if (!tasksList) return;
    const query = taskSearchQuery.trim().toLowerCase(); let count = 0;
    const byId = new Map(supportTasks.map(task => [String(task.erpTaskId || task.id), task]));
    for (const card of tasksList.querySelectorAll("[data-task-card]")) {
      const task = byId.get(card.dataset.taskCard);
      const matchesStatus = activeTaskStatus === "all" || normalizeTaskStatus(task?.stage) === activeTaskStatus;
      const searchable = [task?.title, task?.id, task?.erpTaskId, task?.company, task?.project, task?.assignedTo,
        task?.stage, task?.priority, task?.deadline, formatDate(task?.deadline), cleanRichText(task?.description)].map(value => String(value || "")).join(" ").toLowerCase();
      card.hidden = !matchesStatus || Boolean(query && !searchable.includes(query));
      if (!card.hidden) {
        count++;
        const thread = card.querySelector("[data-task-thread]");
        if (taskScopeReady && thread && !thread.hidden && thread.dataset.loaded !== "true")
          void loadTaskThread(card.dataset.taskCard, thread);
      }
    }
    if (taskCount) taskCount.textContent = String(count);
    let empty = tasksList.querySelector("[data-task-search-empty]");
    if (!empty) { empty = document.createElement("p"); empty.className = "support-empty"; empty.dataset.taskSearchEmpty = "true"; tasksList.append(empty); }
    empty.hidden = count > 0;
    empty.textContent = supportTasks.length ? "No tasks match the current search and status filter." : "No tasks found for this account.";
  };
  const renderTasks = (tasks = supportTasks, { authoritative = false, loading = false, scopeVerified = false } = {}) => {
    // A partial read may still explicitly revoke a particular Task; that evidence wins immediately.
    const revoked = new Set((Array.isArray(tasks) ? tasks : []).filter(task => task.available === false)
      .map(task => String(task.erpTaskId || task.id)));
    const rendered = new Map([...tasksList?.querySelectorAll("[data-task-card]") || []].map(card => [card.dataset.taskCard, card]));
    for (const id of revoked) {
      taskReplyDrafts.delete(id); taskThreadRequests.get(id)?.cancellation.abort(); taskThreadRequests.delete(id);
      rendered.get(id)?.remove();
      taskStatusController.setTaskScope(id, false, true);
    }
    if (loading) {
      supportTasks = supportTasks.filter(task => !revoked.has(String(task.erpTaskId || task.id)));
      taskStatusController.setTaskScope(taskStatusController.getState().taskId, false);
      setTaskScopeReady(false); updateTaskFilterCounts(); applyTaskVisibility(); return;
    }
    supportTasks = Array.isArray(tasks) ? tasks : [];
    const readable = supportTasks.filter(task => task.available !== false);
    const ids = new Set(readable.map(task => String(task.erpTaskId || task.id)));
    // Navigating an already-rendered list is not fresh evidence that UNKNOWN access recovered.
    if (scopeVerified) for (const id of ids) statusScopeUncertain.delete(id);
    const statusTask = taskStatusController.getState().taskId;
    if (scopeVerified && statusTask) taskStatusController.setTaskScope(statusTask, ids.has(statusTask), authoritative && !ids.has(statusTask));
    if (authoritative) for (const id of taskReplyDrafts.keys()) if (!ids.has(id)) taskReplyDrafts.delete(id);
    for (const [id, state] of taskThreadRequests) if (!ids.has(id)) {
      if (!authoritative && !revoked.has(id)) rememberTaskReply(id, state.container.querySelector("[data-task-reply-form] [name=message]"));
      state.cancellation.abort(); taskThreadRequests.delete(id);
    }
    updateTaskFilterCounts();
    if (!tasksList) return;
    const focused = tasksList.contains(document.activeElement) ? document.activeElement : null;
    const selection = focused?.tagName === "TEXTAREA" ? [focused.selectionStart, focused.selectionEnd, focused.selectionDirection] : null;
    const existing = new Map([...tasksList.querySelectorAll("[data-task-card]")].map(card => [card.dataset.taskCard, card]));
    for (const [id, card] of existing) if (!ids.has(id)) card.remove();
    for (const task of readable) {
      const id = String(task.erpTaskId || task.id), template = document.createElement("template");
      template.innerHTML = renderTaskCard(task);
      const fresh = template.content.firstElementChild, card = existing.get(id);
      if (!card) { tasksList.append(fresh); existing.set(id, fresh); continue; }
      const thread = card.querySelector("[data-task-thread]");
      const threadStatus = thread?.querySelector(".support-thread-status");
      if (threadStatus) threadStatus.textContent = task.stage || task.status || "";
      for (const child of [...card.children]) if (child !== thread) child.remove();
      card.prepend(...[...fresh.children].filter(child => !child.hasAttribute("data-task-thread")));
      const toggle = card.querySelector("[data-task-thread-toggle]");
      if (toggle && thread) { toggle.setAttribute("aria-expanded", String(!thread.hidden)); toggle.textContent = thread.hidden ? "Conversation & activity" : "Hide conversation"; }
    }
    let cursor = tasksList.firstElementChild;
    for (const task of readable) {
      const id = String(task.erpTaskId || task.id), card = existing.get(id);
      if (card === cursor) cursor = cursor.nextElementSibling;
      else tasksList.insertBefore(card, cursor);
    }
    for (const node of [...tasksList.children]) if (!node.hasAttribute("data-task-card") && !node.hasAttribute("data-task-search-empty")) node.remove();
    setTaskScopeReady(true); applyTaskVisibility();
    if (focused?.isConnected && !focused.closest("[data-task-card]")?.hidden && !focused.disabled) {
      focused.focus({ preventScroll: true }); if (selection) focused.setSelectionRange(...selection);
    }
  };

  tasksList?.addEventListener("click", async event => {
    const thread = event.target.closest("[data-task-thread]");
    if (!thread) return;
    const state = taskThreadRequests.get(thread.dataset.taskThread);
    if (!taskScopeReady || statusScopeUncertain.has(state?.taskId) || !taskRequestCurrent(state)) return;
    if (event.target.closest("[data-task-attachments-refresh]")) { await loadTaskAttachments(state); return; }
    if (event.target.closest("[data-task-conversation-retry]")) { if (state.replyBusy) return; await loadTaskThread(state.taskId, thread, { force: true }); return; }
    if (event.target.closest("[data-task-attachments-more]")) { state.visibleAttachmentCount += 50; renderTaskAttachments(state); return; }
    const button = event.target.closest("[data-task-attachment-download]");
    const file = state.attachments.find(item => item.id === button?.dataset.taskAttachmentDownload);
    if (!button || !file || button.disabled || state.downloading.has(file.id)) return;
    state.downloading.add(file.id); button.disabled = true;
    const feedback = state.attachmentsSection.querySelector("[data-task-attachment-feedback]");
    feedback.setAttribute("role", "status"); feedback.textContent = "Downloading " + file.fileName + "…";
    try {
      const result = await downloadSupportTaskAttachment({ taskId: state.taskId, attachment: file, signal: state.cancellation.signal,
        fetchContent: async (path, { signal }) => {
          if (!taskRequestCurrent(state)) throw new DOMException("Task session changed.", "AbortError");
          const url = new URL(apiBaseUrl + path, window.location.origin);
          if (url.origin !== window.location.origin || url.pathname !== path || url.search || url.hash)
            throw new Error("Attachments must use this Support Portal's authenticated connection.");
          const response = await fetch(url.href, { method: "GET", credentials: "same-origin", cache: "no-store", redirect: "error",
            headers: { Authorization: "Bearer " + state.token }, signal });
          if (!taskRequestCurrent(state)) throw new DOMException("Task session changed.", "AbortError");
          return response;
        },
        saveDownload: async options => {
          if (!taskRequestCurrent(state)) throw new DOMException("Task session changed.", "AbortError");
          return saveCurrentSupportDownload(options);
        } });
      if (taskRequestCurrent(state)) feedback.textContent = downloadStatus(result);
    } catch (error) {
      if (!taskRequestCurrent(state) || error?.name === "AbortError") return;
      if ([401, 403].includes(error.status)) { handleSupportAccessLost(error, "Attachment access changed. Refreshing your workspace."); return; }
      feedback.setAttribute("role", "alert"); feedback.textContent = error.message || "Attachment download failed. Try again.";
    } finally { state.downloading.delete(file.id); if (taskRequestCurrent(state) && button.isConnected) button.disabled = false; }
  });

  tasksList?.addEventListener("click", async (event) => {
    const toggle = event.target.closest("[data-task-thread-toggle]");
    if (!toggle) return;
    const taskId = toggle.dataset.taskThreadToggle;
    const card = toggle.closest("[data-task-card]");
    const thread = card?.querySelector("[data-task-thread]");
    if (!thread) return;
    const opening = thread.hidden;
    thread.hidden = !opening;
    toggle.setAttribute("aria-expanded", opening ? "true" : "false");
    toggle.textContent = opening ? "Hide conversation" : "Conversation & activity";
    if (opening) {
      await loadTaskThread(taskId, thread);
    }
  });

  tasksList?.addEventListener("input", event => {
    const form = event.target.closest("[data-task-reply-form]");
    if (form && event.target.name === "message") rememberTaskReply(form.dataset.taskId, event.target);
  });
  tasksList?.addEventListener("submit", async (event) => {
    const form = event.target.closest("[data-task-reply-form]");
    if (!form) return;
    event.preventDefault();
    const taskId = form.dataset.taskId, state = taskThreadRequests.get(taskId);
    if (!taskScopeReady || statusScopeUncertain.has(taskId) || !taskRequestCurrent(state) || state.replyBusy) return;
    const textarea = form.elements.message;
    const feedback = form.querySelector("[data-task-reply-feedback]");
    const submitButton = form.querySelector('button[type="submit"]');
    const message = textarea?.value?.trim() || "";
    if (!message) {
      if (feedback) { feedback.textContent = "Enter a reply before sending."; feedback.setAttribute("role", "alert"); }
      textarea?.focus();
      return;
    }

    rememberTaskReply(taskId, textarea);
    const submittedText = textarea.value;
    state.replyBusy = true;
    try {
      if (submitButton) submitButton.disabled = true;
      if (feedback) feedback.textContent = "Sending...";
      await apiJsonRequest(
        "/api/support/tasks/" + encodeURIComponent(taskId) + "/reply",
        { method: "POST", payload: { message }, auth: true, sessionToken: state.token, signal: state.cancellation.signal, allowPhpFallback: false }
      );
      if (!taskRequestCurrent(state)) return;
      const unchanged = textarea.value === submittedText;
      if (unchanged) { textarea.value = ""; taskReplyDrafts.delete(taskId); }
      else rememberTaskReply(taskId, textarea);
      const notice = unchanged ? "Reply saved to ERP activity." : "Reply saved. Your newer unsent draft is retained.";
      if (feedback) feedback.textContent = notice;
      const thread = form.closest("[data-task-thread]");
      state.replyBusy = false;
      if (thread) { thread.dataset.loaded = "false"; await loadTaskThread(taskId, thread, { force: true, replyNotice: notice }); }
    } catch (error) {
      if (!taskRequestCurrent(state) || error?.name === "AbortError") return;
      if ([401, 403].includes(error.status)) { handleSupportAccessLost(error, "Task access changed. Refreshing your workspace."); return; }
      if (feedback) { feedback.textContent = error instanceof Error ? error.message : "Reply could not be saved."; feedback.setAttribute("role", "alert"); }
    } finally {
      state.replyBusy = false;
      if (taskRequestCurrent(state) && submitButton.isConnected) submitButton.disabled = !taskScopeReady;
    }
  });

  taskFilterButtons.forEach((button) => {
    button.addEventListener("click", () => {
      activeTaskStatus = button.dataset.taskStatus || "all";
      taskFilterButtons.forEach((item) => {
        const active = item === button;
        item.classList.toggle("is-active", active);
        item.setAttribute("aria-pressed", active ? "true" : "false");
      });
      applyTaskVisibility();
    });
  });

  const clientOverviewPanel = document.createElement("div");
  clientOverviewPanel.className = "sp-client-dashboard";
  const clientDashboardView = supportPortal.querySelector('[data-support-view="dashboard"]');
  clientDashboardView?.querySelector(".support-dashboard-metrics")?.after(clientOverviewPanel);
  const renderClientOverview = (overview) => {
    clientOverviewPanel.hidden = !verifiedSupportAccess.isClient;
    clientDashboardView?.classList.toggle("sp-client-dashboard-ready", verifiedSupportAccess.isClient);
    clientOverviewPanel.innerHTML = verifiedSupportAccess.isClient
      ? renderSupportClientDashboard(overview, verifiedSupportUser) : "";
  };
  const openSupportTask = (taskId, taskSource = null) => {
    if (!taskId || verifiedSupportAccess.kind === "Denied") return;
    activeTaskStatus = "all"; taskSearchQuery = "";
    const available = taskSource || (supportTasks.some(task => String(task.erpTaskId || task.id) === String(taskId))
      ? supportTasks : verifiedSupportAccess.isStaff ? personalTasks : supportTasks);
    renderTasks(available);
    taskFilterButtons.forEach(b => b.classList.toggle("is-active", b.dataset.taskStatus === "all"));
    activateSupportTab("tasks");
    const card = Array.from(tasksList?.querySelectorAll("[data-task-card]") || [])
      .find(node => node.dataset.taskCard === String(taskId));
    if (card) {
      card.scrollIntoView({ behavior:"smooth", block:"start" });
      const toggle = card.querySelector("[data-task-thread-toggle]");
      if (toggle?.getAttribute("aria-expanded") !== "true") toggle?.click();
    }
  };
  clientOverviewPanel.addEventListener("click", (event) => {
    const target = event.target.closest("[data-admin-open-task]");
    if (target) { openSupportTask(target.dataset.adminOpenTask); return; }
    if (event.target.closest("[data-client-go-tasks]")) activateSupportTab("tasks");
    if (event.target.closest("[data-client-go-projects]")) activateSupportTab("projects");
  });
  sidebarLinks.addEventListener("click", (event) => {
    const company = event.target.closest("[data-select-company]");
    if (company && verifiedSupportAccess.isAdmin) {
      activateSupportTab("dashboard");
      const filter = adminPanel.querySelector("[data-admin-company]");
      if (filter) { filter.value = company.dataset.selectCompany; filter.dispatchEvent(new Event("change",{bubbles:true})); }
      document.getElementById("sp-admin-tasks")?.scrollIntoView({ behavior:"smooth",block:"start" });
      return;
    }
    const action = event.target.closest("[data-client-go-projects], [data-sidebar-open-list]");
    if (action) activateSupportTab(action.dataset.sidebarOpenList || "projects");
  });
  sidebarFooter?.addEventListener("click", (event) => {
    if (event.target.closest("[data-sidebar-request]")) activateSupportTab(verifiedSupportAccess.isStaff ? "my-tasks" : "new-task");
  });
  // Support Admin sees all support-enabled ERP companies, with project/status rollups.
  let adminTaskIds = null;
  const adminPanel = document.createElement("section");
  adminPanel.className = "support-admin-center";
  adminPanel.hidden = true;
  const dashboardView = supportPortal.querySelector('[data-support-view="dashboard"]');
  dashboardView?.append(adminPanel);
  const assigneeDashboardPanel = document.createElement("div");
  assigneeDashboardPanel.className = "support-assignee-dashboard";
  assigneeDashboardPanel.hidden = true;
  dashboardView?.append(assigneeDashboardPanel);

  const hasFreshAssigneeAccess = () => verifiedSupportAccess.kind === "Assignee" &&
    Boolean(verifiedSupportUser && verifiedSessionToken && verifiedSessionToken === getStoredAuthToken());
  const assigneeInsightOptions = () => ({
    identity: verifiedSupportUser, loading: personalTaskLoading,
    error: personalTaskError || personalInsightsRefreshError,
    filters: personalReportFilters, timeState: personalTimeState,
  });
  const renderAssigneeInsights = () => {
    const allowed = hasFreshAssigneeAccess();
    const focused = assigneeReportsView.contains(document.activeElement) &&
      document.activeElement.closest("[data-assignee-task-filters]") ? document.activeElement : null;
    const name = focused?.name;
    const submitted = focused?.matches('button[type="submit"]');
    const cursor = name === "query" ? focused.selectionStart : null;
    assigneeDashboardPanel.hidden = !allowed;
    dashboardView?.classList.toggle("is-assignee-dashboard", allowed);
    assigneeDashboardPanel.innerHTML = allowed
      ? renderSupportAssigneeDashboard(personalTaskOverview, verifiedSupportUser, assigneeInsightOptions()) : "";
    assigneeReportsView.innerHTML = allowed
      ? renderSupportAssigneeReports(personalTaskOverview, verifiedSupportUser, assigneeInsightOptions()) : "";
    if (!allowed) assigneeReportsView.hidden = true;
    if (allowed && ["query", "status", "project", "priority"].includes(name)) {
      const field = assigneeReportsView.querySelector('[data-assignee-task-filters] [name="' + name + '"]');
      field?.focus({ preventScroll: true });
      if (name === "query" && cursor !== null) field?.setSelectionRange(cursor, cursor);
    } else if (allowed && submitted) {
      assigneeReportsView.querySelector('[data-assignee-task-filters] button[type="submit"]')?.focus({ preventScroll: true });
    }
    syncTaskStatusScopeControls();
  };
  const applyAssigneeReportFilters = event => {
    if (!hasFreshAssigneeAccess()) return;
    const form = event.target.closest("[data-assignee-task-filters]");
    if (!form || event.type === "input" && event.target.name !== "query" ||
        event.type === "change" && event.target.name === "query") return;
    personalReportFilters = Object.fromEntries(new FormData(form));
    const headerSearch = topToolbar.querySelector("[data-premium-search]");
    if (headerSearch) headerSearch.value = personalReportFilters.query || "";
    renderAssigneeInsights();
  };
  assigneeReportsView.addEventListener("input", applyAssigneeReportFilters);
  assigneeReportsView.addEventListener("change", applyAssigneeReportFilters);
  assigneeReportsView.addEventListener("submit", event => {
    if (!event.target.closest("[data-assignee-task-filters]")) return;
    event.preventDefault();
    applyAssigneeReportFilters(event);
  });
  const handleAssigneeInsightClick = event => {
    if (!hasFreshAssigneeAccess()) return;
    const button = event.target.closest("button");
    if (!button || button.disabled) return;
    if (button.hasAttribute("data-assignee-go")) {
      activateSupportTab(button.dataset.assigneeGo); return;
    }
    if (button.hasAttribute("data-assignee-filter-reset")) {
      personalReportFilters = {};
      const headerSearch = topToolbar.querySelector("[data-premium-search]");
      if (headerSearch) headerSearch.value = "";
      renderAssigneeInsights();
      assigneeReportsView.querySelector('[data-assignee-task-filters] [name="query"]')?.focus();
      return;
    }
    if (button.hasAttribute("data-staff-refresh")) {
      loadSupportOverview({ refreshTotals: true }); return;
    }
    if (button.hasAttribute("data-staff-open-task")) {
      const catalog = supportMyTaskCatalog(personalTaskOverview);
      const row = catalog.tasks.find(item => String(item.erpTaskId || item.id) === button.dataset.staffOpenTask);
      if (!personalTaskLoading && !personalTaskError && !personalInsightsRefreshError &&
          supportTaskCatalogActionable(catalog) && row && row.available !== false &&
          row.assignedTo === verifiedSupportUser.erpUser &&
          catalog.erpSite === verifiedSupportUser.erpSite && catalog.erpUser === verifiedSupportUser.erpUser) {
        openSupportTask(button.dataset.staffOpenTask, personalTasks);
      }
    }
  };
  assigneeDashboardPanel.addEventListener("click", handleAssigneeInsightClick);
  assigneeReportsView.addEventListener("click", handleAssigneeInsightClick);

  const markPersonalLoading = (root, loading) => {
    const card = root.querySelector("[data-admin-go-my-tasks]")?.closest(".sp-panel");
    const status = card?.querySelector('[role="status"]');
    if (status && loading) {
      status.dataset.supportPersonalLoading = "";
      status.setAttribute("aria-busy", "true");
    }
  };
  const renderAdminPersonal = (overview, personal) => {
    if (!verifiedSupportAccess.isAdmin) return;
    const template = document.createElement("template");
    template.innerHTML = renderSupportAdminDashboard(overview, verifiedSupportUser, personal, adminTaskFilters);
    markPersonalLoading(template.content, personal.loading);
    const current = adminPanel.querySelector("[data-admin-go-my-tasks]")?.closest(".sp-panel");
    const next = template.content.querySelector("[data-admin-go-my-tasks]")?.closest(".sp-panel");
    if (current && next) current.replaceWith(next);
    syncTaskStatusScopeControls();
  };
  const renderAdminOverview = (overview, personal) => {
    if (!verifiedSupportAccess.isAdmin) {
      adminPanel.innerHTML = "";
      adminPanel.hidden = true;
      dashboardView?.classList.remove("is-admin-dashboard");
      adminTaskIds = null;
      return;
    }
    const tasks = Array.isArray(overview.tasks) ? overview.tasks : [];
    const incoming = adminTaskIds ? tasks.filter(task => !adminTaskIds.has(String(task.id)) &&
      (task.origin === "CLIENT_TICKET" || task.isClientIntake === true)) : [];
    adminTaskIds = new Set(tasks.map(task => String(task.id)));
    adminPanel.hidden = false;
    dashboardView?.classList.add("is-admin-dashboard");
    adminPanel.innerHTML = renderSupportAdminDashboard(overview, verifiedSupportUser, personal, adminTaskFilters);
    markPersonalLoading(adminPanel, personal.loading);
    syncTaskStatusScopeControls();
    if (incoming.length) {
      const message = incoming.length + " new support task(s): " +
        incoming.slice(0,3).map(t => (t.company||"") + " - " + t.title).join("; ");
      const alert = adminPanel.querySelector("[data-admin-notice]");
      if (alert) { alert.hidden = false; alert.textContent = message; }
      if ("Notification" in window && Notification.permission === "granted") {
        new Notification("New ABiT support tasks", { body: message });
      }
    }
  };
  adminPanel.addEventListener("change", (event) => {
    if (!verifiedSupportAccess.isAdmin) return;
    if (!event.target.closest("[data-admin-company], [data-admin-status]")) return;
    adminTaskFilters.company = adminPanel.querySelector("[data-admin-company]")?.value || "";
    adminTaskFilters.status = adminPanel.querySelector("[data-admin-status]")?.value || "";
    applyPremiumSearch();
  });
  adminPanel.addEventListener("click", async (event) => {
    if (!verifiedSupportAccess.isAdmin) return;
    if (event.target.closest("[data-admin-go-my-tasks]")) { activateSupportTab("my-tasks"); return; }
    if (event.target.closest("[data-admin-notifications]")) {
      if ("Notification" in window) await Notification.requestPermission();
      return;
    }
    const company=event.target.closest("[data-select-company]");
    if (company) {
      const filter=adminPanel.querySelector("[data-admin-company]");
      if (filter) {
        filter.value=company.dataset.selectCompany;
        filter.dispatchEvent(new Event("change",{bubbles:true}));
      }
      document.getElementById("sp-admin-tasks")?.scrollIntoView({behavior:"smooth",block:"start"});
      return;
    }
    if(event.target.closest("[data-admin-scroll-tasks]")) {
      document.getElementById("sp-admin-tasks")?.scrollIntoView({behavior:"smooth",block:"start"});
      return;
    }
    const notifyButton=event.target.closest("[data-admin-notify-task]");
    if (notifyButton) {
      const message=window.prompt("Instructions for the assigned ERPNext user (saved in Task activity):");
      if (!message?.trim()) return;
      notifyButton.disabled=true;
      const notice=adminPanel.querySelector("[data-admin-notice]");
      try {
        const result=await apiJsonRequest("/api/support/admin/tasks/"+
          encodeURIComponent(notifyButton.dataset.adminNotifyTask)+"/notify",
          {method:"POST",payload:{message:message.trim()},auth:true});
        if (notice) {
          notice.hidden=false;
          notice.textContent=result.notified+" assigned ERP users notified"+
            (result.failed ? "; "+result.failed+" failed." : ".");
        }
      } catch(error) {
        if (notice) {notice.hidden=false;notice.textContent=error.message||"Notification failed.";}
      } finally {notifyButton.disabled=false;}
      return;
    }
    const task=event.target.closest("[data-admin-open-task]");
    if (task) openSupportTask(task.dataset.adminOpenTask);
  });
  const renderPersonalTasks = () => {
    staffView.innerHTML = verifiedSupportAccess.isStaff
      ? renderSupportMyTasks(personalTaskOverview, verifiedSupportUser, personalTaskError, personalTaskFilters, personalTaskLoading, personalTimeState) : "";
    syncTaskStatusScopeControls();
  };
  const applyStaffFilters = event => {
    if (!verifiedSupportAccess.isStaff || verifiedSessionToken !== getStoredAuthToken()) return;
    const form = event.target.closest("[data-staff-task-filters]");
    if (!form || (event.type === "input" && event.target.name !== "query") ||
        (event.type === "change" && event.target.name === "query")) return;
    const focused = event.target.name;
    const cursor = focused === "query" ? event.target.selectionStart : null;
    personalTaskFilters = Object.fromEntries(new FormData(form));
    const headerSearch = topToolbar.querySelector("[data-premium-search]");
    if (headerSearch) headerSearch.value = personalTaskFilters.query || "";
    renderPersonalTasks();
    const field = staffView.querySelector('[name="' + focused + '"]');
    field?.focus();
    if (focused === "query" && cursor !== null) field?.setSelectionRange(cursor, cursor);
  };
  staffView.addEventListener("input", applyStaffFilters);
  staffView.addEventListener("change", applyStaffFilters);
  staffView.addEventListener("submit", event => { if (event.target.closest("[data-staff-task-filters]")) event.preventDefault(); });
  staffView.addEventListener("click", (event) => {
    if (!verifiedSupportAccess.isStaff || verifiedSessionToken !== getStoredAuthToken()) return;
    const track = event.target.closest("[data-staff-track-time]");
    if (track) {
      const catalog = supportMyTaskCatalog(personalTaskOverview);
      const row = catalog.tasks.find(item => (item.erpTaskId || item.id) === track.dataset.staffTrackTime);
      if (track.disabled || !verifiedSupportAccess.canRecordTime || !supportTaskCatalogActionable(catalog) ||
          !row || row.available === false || row.canStart !== true || !row.application?.id || !syncOperationsIdentity()) return;
      // Selection performs one fresh read; the Start form remains the only mutation.
      const selection = operationsController.selectTimeTask(track.dataset.staffTrackTime);
      activateSupportTab("time");
      selection.then(selected => {
        if (selected && freshOperations() && activeSupportTabName === "time" &&
            operationsController.getState().selectedTimeTaskId === selected.id) {
          operationViews.time.querySelector('[data-time-start] [name="description"]')?.focus();
        }
      });
      return;
    }
    const task = event.target.closest("[data-staff-open-task]");
    if (task) {
      const catalog = supportMyTaskCatalog(personalTaskOverview);
      const row = catalog.tasks.find(item => (item.erpTaskId || item.id) === task.dataset.staffOpenTask);
      if (!task.disabled && supportTaskCatalogActionable(catalog) && row && row.available !== false) {
        openSupportTask(task.dataset.staffOpenTask, personalTasks);
      }
      return;
    }
    if (event.target.closest("[data-staff-filter-reset]")) {
      personalTaskFilters = {};
      const headerSearch = topToolbar.querySelector("[data-premium-search]");
      if (headerSearch) headerSearch.value = "";
      renderPersonalTasks(); return;
    }
    if (event.target.closest("[data-staff-internal-create]")) { activateSupportTab("internal-task"); return; }
    if (event.target.closest("[data-staff-refresh]")) loadSupportOverview({ refreshTotals: true });
  });
  const attachmentRecoveryPanel = document.createElement("section");
  attachmentRecoveryPanel.className = "support-task-attachments support-attachment-recovery";
  attachmentRecoveryPanel.dataset.clientAttachmentRecovery = "true";
  attachmentRecoveryPanel.setAttribute("aria-label", "Attachment checks");
  attachmentRecoveryPanel.hidden = true;
  alertBox?.after(attachmentRecoveryPanel);
  let attachmentRecoveryReferences = [], attachmentRecoveryRender = 0;
  const attachmentRecoveryBusy = new Set();
  const renderAttachmentRecoveries = (message = "", isError = false) => {
    attachmentRecoveryPanel.replaceChildren();
    attachmentRecoveryPanel.hidden = !verifiedSupportAccess.isClient || (!attachmentRecoveryReferences.length && !message);
    if (attachmentRecoveryPanel.hidden) return;
    const title = document.createElement("h3"), copy = document.createElement("p"), feedback = document.createElement("p"), list = document.createElement("ul");
    title.textContent = "Attachment checks";
    copy.textContent = "These tasks were created. Check the original request to confirm attachment results; this does not upload files again.";
    feedback.textContent = message; feedback.hidden = !message; feedback.dataset.clientAttachmentFeedback = "true";
    feedback.setAttribute("role", isError ? "alert" : "status"); feedback.setAttribute("aria-live", isError ? "assertive" : "polite");
    for (const reference of attachmentRecoveryReferences) {
      const row = document.createElement("li"), details = document.createElement("span"), task = document.createElement("strong"), request = document.createElement("small"), button = document.createElement("button");
      task.textContent = reference.taskId; request.textContent = "Request: " + reference.requestId; details.append(task, request);
      button.type = "button"; button.className = "sp-plain-btn"; button.dataset.clientAttachmentCheck = reference.requestId;
      button.disabled = attachmentRecoveryBusy.has(reference.requestId);
      button.textContent = button.disabled ? "Checking attachment status…" : "Check attachment status";
      button.setAttribute("aria-label", "Check attachment status for " + reference.taskId);
      row.append(details, button); list.append(row);
    }
    attachmentRecoveryPanel.append(title, copy, feedback, list);
  };
  const refreshAttachmentRecoveries = async () => {
    const version = ++attachmentRecoveryRender, generation = clientDraftGeneration, token = verifiedSessionToken;
    const current = () => version === attachmentRecoveryRender && generation === clientDraftGeneration &&
      token && token === verifiedSessionToken && token === getStoredAuthToken() && verifiedSupportAccess.isClient;
    if (!verifiedSupportAccess.isClient || !clientIntake) { attachmentRecoveryReferences = []; renderAttachmentRecoveries(); return; }
    try {
      const references = await clientIntake.attachmentRecoveries();
      if (current()) { attachmentRecoveryReferences = references; renderAttachmentRecoveries(); }
    } catch (error) {
      if (current()) { attachmentRecoveryReferences = []; renderAttachmentRecoveries(error.message || "Attachment check references could not be loaded.", true); }
    }
  };
  attachmentRecoveryPanel.addEventListener("click", async event => {
    const button = event.target.closest("[data-client-attachment-check]");
    const reference = attachmentRecoveryReferences.find(item => item.requestId === button?.dataset.clientAttachmentCheck);
    if (!reference || button.disabled || attachmentRecoveryBusy.has(reference.requestId)) return;
    const generation = clientDraftGeneration, token = verifiedSessionToken;
    const current = () => generation === clientDraftGeneration && token && token === verifiedSessionToken &&
      token === getStoredAuthToken() && verifiedSupportAccess.isClient;
    if (!current()) return;
    attachmentRecoveryBusy.add(reference.requestId); renderAttachmentRecoveries("Checking attachment status for " + reference.taskId + "…");
    try {
      const result = await clientIntake.checkAttachments(reference);
      if (!current()) return;
      await refreshAttachmentRecoveries();
      if (!current()) return;
      const remaining = result.attachmentErrors.length;
      const message = "Task " + reference.taskId + ": " + result.attachmentCount + " attachment(s) confirmed." +
        (remaining ? " " + remaining + " attachment result(s) still need attention. " + result.attachmentErrors.join(" ") : " All attachment results are confirmed.") +
        " Request: " + reference.requestId + ".";
      setAlert(message, remaining > 0);
    } catch (error) {
      if (!current() || error?.name === "AbortError") return;
      if ([401, 403].includes(error.status)) { handleSupportAccessLost(error, "Attachment access changed. Refreshing your workspace."); return; }
      renderAttachmentRecoveries(error.message || "Attachment status is unconfirmed. Keep the original request and check again.", true);
    } finally {
      attachmentRecoveryBusy.delete(reference.requestId);
      if (current()) {
        const currentButton = Array.from(attachmentRecoveryPanel.querySelectorAll("[data-client-attachment-check]"))
          .find(item => item.dataset.clientAttachmentCheck === reference.requestId);
        if (currentButton) { currentButton.disabled = false; currentButton.textContent = "Check attachment status"; }
      }
    }
  });
  const clearClientTicketDraft = () => {
    clientDraftGeneration++;
    for (const cancellation of supportDownloadControllers) cancellation.abort();
    supportDownloadControllers.clear();
    closeTaskThreadRequests(); taskReplyDrafts.clear(); statusScopeUncertain.clear(); taskScopeReady = false; taskScopeFocus = null;
    attachmentRecoveryRender++; attachmentRecoveryReferences = []; attachmentRecoveryBusy.clear();
    attachmentRecoveryPanel.hidden = true; attachmentRecoveryPanel.replaceChildren();
    clientTicketSubmitting = false;
    for (const cancel of [...clientDraftReaders]) cancel();
    clientDraftReaders.clear();
    clientIntake?.reset();
    ticketForm?.reset();
    if (ticketForm?.elements.attachments) ticketForm.elements.attachments.value = "";
    for (const field of ticketForm?.elements || []) field.setCustomValidity?.("");
    if (selectedFilesBox) { selectedFilesBox.hidden = true; selectedFilesBox.replaceChildren(); }
  };

  const renderSignedOut = ({ showLogin = true } = {}) => {
    clearClientTicketDraft();
    personalTotals.reset(); personalTimeState = {};
    verifiedSupportAccess = supportWorkspaceAccess(null);
    delete supportPortal.dataset.supportStaff;
    verifiedSupportUser = null;
    verifiedSessionToken = "";
    personalTasks = [];
    personalTaskOverview = null;
    personalTaskFilters = {};
    personalReportFilters = {};
    activeTaskStatus = "all"; taskSearchQuery = "";
    adminTaskFilters = { query: "", company: "", status: "" };
    const search = topToolbar.querySelector("[data-premium-search]");
    if (search) search.value = "";
    personalInsightsRefreshError = "";
    personalTaskError = "";
    personalTaskLoading = false;
    lastWorkspaceSyncAt = null;
    setStaffRefreshStatus(null);
    internalController.setIdentity(null, "");
    operationsController.setIdentity(null, "");
    assignmentController.setIdentity(null, "");
    taskStatusController.clear();
    adminAssignmentTasks = [];
    reportsController.clear();
    commandController.clear(); commandSpeech.abort();
    clearPlatform();
    messagingController.setIdentity(null, "");
    applicationsController.setIdentity(null, "");
    staffView.innerHTML = "";
    staffView.hidden = true;
    assigneeDashboardPanel.innerHTML = "";
    assigneeDashboardPanel.hidden = true;
    assigneeReportsView.innerHTML = "";
    assigneeReportsView.hidden = true;
    assigneeReportsNav.hidden = true;
    dashboardView?.classList.remove("is-assignee-dashboard");
    staffNav.hidden = true;
    devPulseNav.hidden = true;
    devPulseNav.open = false;
    devPulseNav.classList.remove("has-active-child");
    adminPanel.innerHTML = "";
    adminPanel.hidden = true;
    dashboardView?.classList.remove("is-admin-dashboard");
    clientDashboardView?.classList.remove("sp-client-dashboard-ready");
    clientOverviewPanel.hidden=true;
    sidebarLinks.innerHTML="";
    adminTaskIds = null;
    if (showLogin) setSupportAuthState("signed-out");
    else {
      if (signedOutShell) signedOutShell.hidden = true;
      if (signedInShell) signedInShell.hidden = true;
      document.documentElement.classList.remove("support-authenticated");
    }
    if (userHeading) userHeading.textContent = "Sign in to view your workspace.";
    if (userCopy) {
      userCopy.textContent =
        "Use your ABiT-issued username and password to load your workspace.";
    }
    renderMetrics();
    renderTickets([]);
    renderProjects([]);
    renderProjectOptions([]);
    renderTasks([]);
    setFormDisabled(true);
    if (showLogin) {
      setAlert("Sign in to load your support workspace.");
      setAuthStatus("Not signed in.");
    }
  };

  const clearSupportRefresh = () => {
    if (supportRefreshTimer) {
      window.clearInterval(supportRefreshTimer);
      supportRefreshTimer = null;
    }
  };

  const startSupportRefresh = () => {
    clearSupportRefresh();
    const user = readStoredAuthUser();
    if (!user?.sessionToken) {
      return;
    }

    supportRefreshTimer = window.setInterval(() => {
      if (!document.hidden) {
        loadSupportOverview({ silent: true });
      }
    }, supportRefreshMs);
  };

  const applyWorkspaceOverview = (result, user, requestedToken, silent) => {
    const { overview, access, myTasks, myTasksError, myTasksLoading } = result;
    const needsLanding = verifiedSessionToken !== requestedToken || verifiedSupportAccess.kind !== access.kind ||
      String(verifiedSupportUser?.erpSite || "") !== String(overview.erpSite || "") ||
      String(verifiedSupportUser?.erpUser || "") !== String(overview.erpUser || "") ||
      String(verifiedSupportUser?.customer || "") !== String(overview.customer || "") ||
      String(verifiedSupportUser?.clientCode || "") !== String(overview.clientCode || user.clientCode || "");
    // An identity/scope change without a token change still clears every previous
    // account's form, selected files, dialogs and controller state before enabling UI.
    if (needsLanding) renderSignedOut({ showLogin: false });
    adminAssignmentTasks = access.isAdmin && Array.isArray(overview.tasks) ? overview.tasks : [];
    verifiedSupportAccess = access;
    if (access.isStaff) supportPortal.dataset.supportStaff = "true";
    else delete supportPortal.dataset.supportStaff;
    verifiedSessionToken = requestedToken;
    verifiedSupportUser = { ...user, erpUser: overview.erpUser, erpSite: overview.erpSite, customer: overview.customer,
      login: overview.login || user.login,
      accountKind: overview.accountKind, roles: overview.roles, capabilities: overview.capabilities,
      externalTimeTracking: overview.externalTimeTracking || null,
      isSupportAdmin: access.isAdmin, clientCode: overview.clientCode || user.clientCode,
      company: { ...user.company, name: overview.companyName || user.company?.name,
        code: overview.clientCode || user.company?.code } };
    lastWorkspaceSyncAt = new Date().toISOString();
    setStaffRefreshStatus(null);
    const currentUser = verifiedSupportUser;
    syncApplicationIdentity();
    syncMessagingIdentity();
    syncInternalIdentity();
    syncOperationsIdentity();
  syncReportIdentity();
  syncCommandIdentity();
    syncSupportWorkspaceRoute(currentUser);
    setSupportAuthState("authenticated");
    updateStorageNotice();
    const profile = topToolbar.querySelector(".sp-top-name");
    const avatar = topToolbar.querySelector(".sp-top-avatar");
    if (profile) profile.textContent = currentUser.name || currentUser.login || "Support";
    if (avatar) avatar.textContent = (currentUser.name || currentUser.login || "AB").trim().split(/\s+/).slice(0,2).map(part=>part[0]?.toUpperCase()||"").join("");
    supportTabButtons.forEach(button => { button.hidden = button.dataset.supportTab === "applications" ? !hasFreshApplicationAccess() :
      !access.tabs.includes(button.dataset.supportTab) || (access.kind === "Assignee" && button.dataset.supportTab === "tasks"); });
    const eyebrow = supportPortal.querySelector(".support-app-identity .eyebrow");
    if (eyebrow) eyebrow.textContent = access.isAdmin ? "SUPPORT OPERATIONS" : access.isStaff ? "MY WORK" : "CLIENT WORKSPACE";
    if (accountEyebrow) accountEyebrow.textContent = access.isStaff ? "Staff workspace" : originalAccountEyebrow;
    const taskHeading = supportPortal.querySelector('[data-support-view="tasks"] h3');
    if (taskHeading) taskHeading.textContent = access.kind === "Assignee" ? "My Tasks" : originalTaskHeading;
    const requestButton = sidebarFooter?.querySelector("[data-sidebar-request]");
    if (requestButton) requestButton.textContent = access.isStaff ? "My Tasks" : "Request support";
    const workspaceName = currentUser.company?.name || currentUser.name || "Customer";
    const signedInName = currentUser.login || currentUser.email || currentUser.name || "Customer";
    if (userHeading) userHeading.textContent = workspaceName + " workspace";
    if (userCopy) userCopy.textContent = "Signed in as " + signedInName + ". Your updates are synced securely.";
    if (sidebarCompany) sidebarCompany.textContent = workspaceName;
    if (sidebarUser) sidebarUser.textContent = "Signed in as " + signedInName;
    setAuthStatus("Signed in as " + signedInName + ".");
    setFormDisabled(!access.canCreateClientTask);
    personalTasks = Array.isArray(myTasks?.tasks) ? myTasks.tasks : [];
    personalTaskOverview = myTasks;
    personalTaskError = myTasksError;
    personalTaskLoading = Boolean(myTasksLoading);
    personalTimeState = {};
    if (!access.isStaff) personalTotals.reset();
    personalInsightsRefreshError = "";
    if (needsLanding) { personalTaskFilters = {}; personalReportFilters = {}; }
    renderPersonalTasks();
    renderAssigneeInsights();
    const assignmentNotice = myTasksLoading ? "Loading your assigned tasks…" :
      myTasksError || (access.isStaff ? supportMyTasksNotice(myTasks) : "");
    renderAdminOverview(overview, { tasks: personalTasks, error: assignmentNotice, loading: personalTaskLoading,
      actionable: !personalTaskLoading && !myTasksError && supportTaskCatalogActionable(supportMyTaskCatalog(myTasks)) });
    renderClientOverview(overview);
    sidebarLinks.innerHTML = renderSupportSidebar(overview, access.isAdmin);
    renderMetrics(overview.summary);
    renderTickets(overview.tickets);
    renderProjects(overview.projects);
    renderProjectOptions(overview.projects);
    const taskCatalog = access.kind === "Assignee" ? supportMyTaskCatalog(myTasks) : null;
    renderTasks(access.kind === "Assignee" ? personalTasks : overview.tasks, {
      loading: access.kind === "Assignee" && (personalTaskLoading || Boolean(myTasksError) || !supportTaskCatalogActionable(taskCatalog)),
      authoritative: access.kind !== "Assignee" || taskCatalog?.complete === true,
      scopeVerified: access.kind !== "Assignee" || !personalTaskLoading && !myTasksError && supportTaskCatalogActionable(taskCatalog) &&
        taskCatalog.erpSite === currentUser.erpSite && taskCatalog.erpUser === currentUser.erpUser,
    });
    void refreshAttachmentRecoveries();
    if (needsLanding) devPulseNav.open = false;
    const requestedView = parseSupportWorkspaceRoute(window.location.hash);
    const landingView = access.isStaff && requestedView.code.toLowerCase() === String(currentUser.clientCode || "").toLowerCase()
      ? requestedView.tab || access.defaultTab : access.defaultTab;
    activateSupportTab(needsLanding ? landingView : activeSupportTabName,
      { preserveMenuExpansion: !needsLanding, historyMode: "replace", scrollToTop: needsLanding });
    const updated = formatSyncTime(overview.summary?.lastUpdated);
    // Personal assignment notices stay in My Tasks and its dashboard card.
    // Other Staff views must not inherit a fatal banner from that partial list.
    if (canReplaceSupportActionAlert({ silent, currentSource: alertBox?.dataset.supportAlertSource,
        currentIsError: alertBox?.classList.contains("is-error") })) {
      setAlert("Workspace synced" + (updated ? " " + updated : "") + ".", false, "workspace");
    }
  };

  const applyPersonalTotals = (result, state) => {
    if (!verifiedSupportAccess.isStaff || verifiedSessionToken !== getStoredAuthToken() ||
        !personalTaskOverview || personalTaskOverview.ownTimeScopeRevision !== result.myTasks?.ownTimeScopeRevision) return;
    const merged = mergeSupportPersonalTotals(personalTaskOverview, result.myTasks);
    if (!merged) return;
    personalTaskOverview = merged;
    personalTasks = merged.tasks || [];
    personalTimeState = state;
    const rows = new Map(merged.catalog.tasks.map(task => [task.erpTaskId || task.id, task]));
    staffView.querySelectorAll("[data-staff-own-time]").forEach(cell => {
      const task = rows.get(cell.dataset.staffOwnTime);
      if (task) cell.textContent = ownTaskTime(task, state);
    });
    const notice = staffView.querySelector("[data-support-personal-time-status]");
    if (notice) {
      const text = supportPersonalTimeMessage(state);
      notice.textContent = text; notice.hidden = !text;
      notice.dataset.supportPersonalTimeLoading = state.loading ? "true" : "false";
    }
    if (hasFreshAssigneeAccess()) {
      patchSupportAssigneeTime(assigneeDashboardPanel, personalTaskOverview, verifiedSupportUser, assigneeInsightOptions());
      patchSupportAssigneeTime(assigneeReportsView, personalTaskOverview, verifiedSupportUser, assigneeInsightOptions());
    }
    // Patch only existing time cells/status: no table, tab, filter, dialog or
    // Time/internal/reply form is rerendered when this slow proof completes.
  };

  const applyPersonalCatalog = (result) => {
    personalTimeState = {};
    personalTaskOverview = result.myTasks;
    personalTasks = Array.isArray(result.myTasks?.tasks) ? result.myTasks.tasks : [];
    personalTaskError = result.myTasksError;
    personalTaskLoading = false;
    roleRefreshRetries = 0;
    renderPersonalTasks();
    renderAssigneeInsights();
    renderAdminPersonal(result.overview, { tasks: personalTasks,
      error: personalTaskError || supportMyTasksNotice(result.myTasks), loading: false,
      actionable: !personalTaskError && supportTaskCatalogActionable(supportMyTaskCatalog(result.myTasks)) });
    if (hasFreshAssigneeAccess()) {
      const taskCatalog = supportMyTaskCatalog(result.myTasks);
      renderTasks(personalTasks, { loading: Boolean(personalTaskError) || !supportTaskCatalogActionable(taskCatalog),
        authoritative: taskCatalog?.complete === true,
        scopeVerified: !personalTaskError && supportTaskCatalogActionable(taskCatalog) &&
          taskCatalog.erpSite === verifiedSupportUser.erpSite && taskCatalog.erpUser === verifiedSupportUser.erpUser });
    }
    // Reconcile only the Assignee conversation list. Admin all-task scope still comes from overview;
    // background personal completion must not activate a tab or rerender Time/forms.
  };

  const handleWorkspaceFailure = (error, context, silent) => {
    if (!context.isCurrent() || error?.name === "AbortError") return { state: "superseded" };
    const message = error instanceof Error ? error.message : "Support workspace could not be loaded.";
    if (error?.status === 401 || error?.status === 403) {
      sessionGate.reset("");
      persistSupportUser(null);
      renderSignedOut();
      setAuthFeedback(error.status === 401 ? "Your session expired. Sign in again." : message, true);
      return { state: "denied" };
    }
    if (error?.status === 409) {
      renderSignedOut({ showLogin: false });
      if (error.code === "SUPPORT_ROLE_CHANGED" && roleRefreshRetries < 1) {
        roleRefreshRetries += 1;
        setSupportAuthState("checking", "Your access changed. Verifying your current workspace.");
        return loadSupportOverview({ silent: true, force: true });
      }
      setSupportAuthState("retry", "Your access changed while the workspace was loading. Retry to verify your current permissions.");
      return { state: "retry" };
    }
    if (verifiedSessionToken === context.token && verifiedSupportUser) {
      if (verifiedSupportAccess.kind === "Assignee") {
        personalInsightsRefreshError = message;
        renderAssigneeInsights();
      }
      const feedback = verifiedSupportAccess.isStaff && lastWorkspaceSyncAt
        ? supportWorkspaceRefreshFeedback(error, formatSyncTime(lastWorkspaceSyncAt)) : null;
      if (feedback) {
        setStaffRefreshStatus(feedback);
        if (alertBox?.dataset.supportAlertSource === "workspace") setAlert("", false, "workspace");
      } else if (canReplaceSupportActionAlert({ silent,
          currentSource: alertBox?.dataset.supportAlertSource,
          currentIsError: alertBox?.classList.contains("is-error") })) setAlert(message, true, "workspace");
    } else setSupportAuthState("retry", message + " Your saved session has been retained.");
    return { state: "retry" };
  };

  const loadSupportOverview = ({ silent = false, force = false, refreshTotals = false } = {}) => {
    sessionGate.observeToken();
    const user = readStoredAuthUser();
    if (!user?.sessionToken) {
      clearSupportRefresh();
      if (!sessionGate.signInPending()) renderSignedOut();
      return Promise.resolve({ state: sessionGate.signInPending() ? "signing-in" : "signed-out" });
    }
    return sessionGate.runWorkspace(user.sessionToken, async context => {
      if (!context.isCurrent()) return { state: "superseded" };
      if (verifiedSessionToken !== context.token) {
        renderSignedOut({ showLogin: false });
        setSupportAuthState("checking");
      }
      if (!silent) setAlert("Loading support workspace...", false, "workspace");
      const request = path => apiJsonRequest(path, {
        auth: true, sessionToken: context.token, signal: context.signal,
      });
      try {
        const result = await loadSupportWorkspaceOverview(request, { progressiveOwnTime: true });
        if (!context.isCurrent()) return { state: "superseded" };
        applyWorkspaceOverview(result, user, context.token, silent);
        const supplement = workspace => {
          if (!context.isCurrent()) return Promise.resolve();
          const work = personalTotals.update(workspace, { sessionToken: context.token,
            refresh: refreshTotals, isCurrent: context.isCurrent,
            onAccessLost: error => handleWorkspaceFailure(error, context, true) });
          context.hold(work);
          return work;
        };
        if (result.myTasksLoading) {
          const personal = loadSupportPersonalCatalog(request, result, { progressiveOwnTime: true }).then(updated => {
            if (!context.isCurrent()) return { state: "superseded" };
            applyPersonalCatalog(updated);
            supplement(updated);
            return { state: "authenticated" };
          }).catch(error => handleWorkspaceFailure(error, context, true));
          context.hold(personal);
        } else {
          roleRefreshRetries = 0;
          supplement(result);
        }
        return { state: "authenticated" };
      } catch (error) {
        return handleWorkspaceFailure(error, context, silent);
      }
    }, { replace: force });
  };

  const handleSupportAccessLost = (error, message) => {
    if (error?.status === 401) {
      sessionGate.reset("");
      persistSupportUser(null);
      renderSignedOut();
      setAuthFeedback("Your session expired. Sign in again.", true);
      return;
    }
    renderSignedOut({ showLogin: false });
    setSupportAuthState("checking", message);
    loadSupportOverview({ silent: true, force: true });
  };

  loginForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const login = loginForm.elements.login?.value?.trim() || "";
    const password = loginForm.elements.password?.value || "";
    if (!login || !password) {
      setAuthFeedback("Username and password are required.", true);
      return;
    }
    const attempt = sessionGate.beginSignIn();
    if (!attempt) return;
    authFeedbackGeneration++;
    clearClientTicketDraft();
    try {
      setAuthFeedback("");
      setAuthStatus("Signing in...");
      setSupportAuthState("signing-in");
      const { user } = await apiJsonRequest("/api/signin", {
        method: "POST", payload: { login, password }, signal: attempt.signal,
      });
      if (!attempt.isCurrent()) return;
      if (!user?.sessionToken) throw new Error("Sign-in response was invalid. Please contact ABiT support.");
      if (!sessionGate.commitSignIn(attempt, user.sessionToken, () => persistSupportUser(user))) return;
      if (loginForm.elements.password) loginForm.elements.password.value = "";
      setAuthStatus("Verifying your workspace...");
      await loadSupportOverview();
    } catch (error) {
      if (!attempt.isCurrent() || error?.name === "AbortError") return;
      renderSignedOut();
      setAuthStatus("Not signed in.", true);
      setAuthFeedback(error instanceof Error ? error.message :
        "Sign-in could not be completed. Please try again.", true);
    } finally {
      if (sessionGate.finishSignIn(attempt)) {
        const submit = loginForm.querySelector('button[type="submit"]');
        if (submit) submit.disabled = ["checking", "signing-in"].includes(supportPortal.dataset.supportAuthState);
      }
    }
  });

  accessRequestForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const submitButton = accessRequestForm.querySelector('button[type="submit"]');
    const payload = {
      companyName: accessRequestForm.elements.companyName?.value?.trim() || "",
      contactName: accessRequestForm.elements.contactName?.value?.trim() || "",
      email: accessRequestForm.elements.email?.value?.trim() || "",
      phone: accessRequestForm.elements.phone?.value?.trim() || "",
      country: accessRequestForm.elements.country?.value?.trim() || "",
      services: accessRequestForm.elements.services?.value?.trim() || "",
      existingCustomerCode: accessRequestForm.elements.existingCustomerCode?.value?.trim() || "",
    };

    if (!payload.companyName || !payload.contactName || !payload.email) {
      if (accessRequestFeedback) {
        accessRequestFeedback.textContent = "Company, contact person, and email are required.";
        accessRequestFeedback.classList.add("is-error");
      }
      return;
    }

    try {
      if (submitButton) submitButton.disabled = true;
      if (accessRequestFeedback) {
        accessRequestFeedback.textContent = "Submitting access request...";
        accessRequestFeedback.classList.remove("is-error");
      }

      const result = await apiJsonRequest("/api/support/signup", {
        method: "POST",
        payload,
      });

      const requestId = result.request?.id ? ` Reference: ${result.request.id}.` : "";
      if (accessRequestFeedback) {
        accessRequestFeedback.textContent =
          (result.message ||
            "Access request received. ABiT will provision your portal user after verification.") +
          requestId;
        accessRequestFeedback.classList.remove("is-error");
      }
      accessRequestForm.reset();
    } catch (error) {
      if (accessRequestFeedback) {
        accessRequestFeedback.textContent =
          error instanceof Error ? error.message : "Access request could not be submitted.";
        accessRequestFeedback.classList.add("is-error");
      }
    } finally {
      if (submitButton) submitButton.disabled = false;
    }
  });

forgotPasswordButton?.addEventListener("click", async () => {
    const login = loginForm?.elements.login?.value?.trim() || "";
    try {
      forgotPasswordButton.disabled = true;
      setAuthFeedback("");
      setAuthStatus("Opening password recovery options...");
      const { message, recoveryUrl } = await apiJsonRequest("/api/support/forgot-password", {
        method: "POST",
        payload: { login },
      });
      setAuthStatus("Not signed in.");
      setAuthFeedback(message || "Follow the password recovery instructions for your account.");
      // ERPNext manages password reset tokens. Do not collect or reset passwords here.
      if (recoveryUrl && authFeedback) {
        const target = new URL(recoveryUrl, window.location.href);
        if (target.protocol === "https:") {
          const link = document.createElement("a");
          link.className = "support-password-recovery-link";
          link.href = target.href;
          link.textContent = "Open ERPNext password reset";
          link.target = "_blank";
          link.rel = "noopener noreferrer";
          authFeedback.append(document.createTextNode(" "), link);
        }
      }
    } catch (error) {
      setAuthStatus("Not signed in.", true);
      setAuthFeedback(
        error instanceof Error ? error.message : "Password recovery options could not be loaded.",
        true
      );
    } finally {
      forgotPasswordButton.disabled = false;
    }
  });

  ticketForm?.elements.attachments?.addEventListener("change", () => {
    const files = Array.from(ticketForm.elements.attachments.files || []);
    if (!selectedFilesBox) return;
    selectedFilesBox.hidden = files.length === 0;
    selectedFilesBox.innerHTML = files
      .map((file) => `<span>\u{1f4ce} ${escapeText(file.name)} <small>${(file.size / 1024 / 1024).toFixed(1)} MB</small></span>`)
      .join("");
  });

  const fileToBase64 = (file, generation) =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      const cleanup = () => {
        reader.onload = null; reader.onerror = null; reader.onabort = null;
        clientDraftReaders.delete(cancel);
      };
      const cancel = () => {
        cleanup();
        if (reader.readyState === FileReader.LOADING) reader.abort();
        reject(new DOMException("The Client workspace changed.", "AbortError"));
      };
      reader.onload = () => {
        if (generation !== clientDraftGeneration) { cancel(); return; }
        const bytes = String(reader.result || "").split(",").pop() || "";
        cleanup(); resolve(bytes);
      };
      reader.onerror = () => { cleanup(); reject(new Error(`Could not read ${file.name}.`)); };
      reader.onabort = cancel;
      clientDraftReaders.add(cancel);
      if (generation !== clientDraftGeneration) { cancel(); return; }
      try { reader.readAsDataURL(file); }
      catch (error) { cleanup(); reject(error); }
    });

  let clientIntakeStorage = null;
  try { clientIntakeStorage = window.sessionStorage; } catch { /* Intake fails closed if recovery cannot be saved. */ }
  clientIntake = createClientIntakeController({
    storage: clientIntakeStorage,
    getContext: () => verifiedSupportAccess.canCreateClientTask && verifiedSupportUser &&
      verifiedSessionToken && verifiedSessionToken === getStoredAuthToken()
      ? { identity: {
        erpUser: verifiedSupportUser.erpUser, erpSite: verifiedSupportUser.erpSite, customer: verifiedSupportUser.customer,
        accountKind: verifiedSupportUser.accountKind, roles: verifiedSupportUser.roles, capabilities: verifiedSupportUser.capabilities,
      }, sessionKey: verifiedSessionToken } : null,
    request: (path, options) => apiJsonRequest(path, { ...options, auth: true, withResponseMeta: true, allowPhpFallback: false }),
  });
  ticketForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (clientTicketSubmitting) return;
    const user = readStoredAuthUser();
    if (!user?.sessionToken) {
      setAlert("Please sign in before creating a support ticket.", true);
      return;
    }

    if (!verifiedSupportAccess.canCreateClientTask || !verifiedSupportUser || verifiedSessionToken !== user.sessionToken) {
      setAlert("Client task creation is not available for this account.", true);
      return;
    }
    const submitButton = ticketForm.querySelector('button[type="submit"]');
    const files = Array.from(ticketForm.elements.attachments?.files || []);
    if (files.length > 5) {
      setAlert("Please attach no more than 5 files.", true);
      return;
    }
    if (files.some((file) => file.size > 10 * 1024 * 1024)) {
      setAlert("Each attachment must be 10 MB or smaller.", true);
      return;
    }

    const draftGeneration = clientDraftGeneration;
    const submittingClient = { erpUser: verifiedSupportUser.erpUser, erpSite: verifiedSupportUser.erpSite,
      customer: verifiedSupportUser.customer, sessionKey: verifiedSessionToken };
    const isSubmittingClientCurrent = () => draftGeneration === clientDraftGeneration && verifiedSupportAccess.canCreateClientTask &&
      verifiedSessionToken === submittingClient.sessionKey && getStoredAuthToken() === submittingClient.sessionKey &&
      verifiedSupportUser?.erpUser === submittingClient.erpUser && verifiedSupportUser?.erpSite === submittingClient.erpSite &&
      verifiedSupportUser?.customer === submittingClient.customer;
    clientTicketSubmitting = true;
    let payload = null;
    try {
      if (submitButton) submitButton.disabled = true;
      payload = {
        subject: ticketForm.elements.subject?.value?.trim() || "",
        priority: ticketForm.elements.priority?.value || "1",
        projectId: ticketForm.elements.projectId?.value || "",
        message: ticketForm.elements.message?.value?.trim() || "",
        attachments: await Promise.all(
          files.map(async (file) => ({
            fileName: file.name,
            contentType: file.type || "application/octet-stream",
            contentBase64: await fileToBase64(file, draftGeneration),
          }))
        ),
      };
      if (!payload.subject || !payload.message) {
        setAlert("Ticket subject and details are required.", true);
        return;
      }
      if (!isSubmittingClientCurrent()) throw new Error("Your Client workspace changed while attachments were being prepared. Review the current account and form before submitting again.");
      setAlert("Creating support ticket...");
      const createResult = await clientIntake.submit(payload);
      // Completion and the unchanged form reset occur together only after a
      // matching receipt and the same current Client session are verified.
      const currentFiles = Array.from(ticketForm.elements.attachments?.files || []);
      const unchangedForm = (ticketForm.elements.subject?.value?.trim() || "") === payload.subject &&
        (ticketForm.elements.priority?.value || "1") === payload.priority &&
        (ticketForm.elements.projectId?.value || "") === payload.projectId &&
        (ticketForm.elements.message?.value?.trim() || "") === payload.message &&
        currentFiles.length === files.length && currentFiles.every((file, index) => file === files[index]);
      clientIntake.acknowledge(createResult);
      void refreshAttachmentRecoveries();
      if (!unchangedForm) {
        setAlert("Support ticket created. The edited form has been kept and has not been submitted.", true);
        return;
      }
      ticketForm.reset();
      if (selectedFilesBox) {
        selectedFilesBox.hidden = true;
        selectedFilesBox.innerHTML = "";
      }
      setAlert("Support ticket created. Refreshing your workspace...");
      await loadSupportOverview({ silent: true });
      if (!isSubmittingClientCurrent()) return;
      activateSupportTab("tasks");
      if (Array.isArray(createResult?.attachmentErrors) && createResult.attachmentErrors.length) {
        setAlert("Task " + createResult.task.id + " created. " + createResult.attachmentErrors.length +
          " attachment result(s) need attention. " + createResult.attachmentErrors.join(" ") +
          " Request: " + createResult.intake.requestId + "." +
          (createResult.intake.attachmentRecoveryAvailable === true ? " Use Check attachment status to verify the original request." : ""), true);
      } else if (files.length) {
        setAlert("Task created with " + createResult.attachmentCount + " attachment(s) confirmed in ERPNext.");
      } else setAlert("Support ticket created.");
    } catch (error) {
      if (isSubmittingClientCurrent() && error?.name !== "AbortError") {
        setAlert(error instanceof Error ? error.message : "Support ticket could not be created.", true);
        if (["CLIENT_INTAKE_PREVIOUS_COMPLETE", "CLIENT_INTAKE_PREVIOUS_ACCEPTED"].includes(error?.code))
          void refreshAttachmentRecoveries();
      }
    } finally {
      // Drop prepared attachment bytes even when an identity change aborted transport.
      if (payload) {
        for (const file of payload.attachments) file.contentBase64 = "";
        payload.attachments.length = 0;
      }
      files.length = 0;
      if (draftGeneration === clientDraftGeneration) {
        clientTicketSubmitting = false;
        if (submitButton) submitButton.disabled = !verifiedSupportAccess.canCreateClientTask || verifiedSessionToken !== getStoredAuthToken();
      }
    }
  });

  const signOutSupport = () => {
    if (signOutPending?.generation === authFeedbackGeneration) return signOutPending.promise;
    const token = getStoredAuthToken();
    sessionGate.reset("");
    roleRefreshRetries = 0;
    persistSupportUser(null);
    clearSupportRefresh();
    renderSignedOut();
    if (loginForm?.elements.password) loginForm.elements.password.value = "";
    if (!token) {
      setAuthFeedback("Signed out of this browser.");
      return Promise.resolve(false);
    }
    const pending = { generation: authFeedbackGeneration, promise: null };
    signOutPending = pending;
    const current = () => signOutPending === pending && pending.generation === authFeedbackGeneration &&
      !getStoredAuthToken() && !sessionGate.signInPending();
    const cancellation = new AbortController();
    const timeout = window.setTimeout(() => cancellation.abort(), 10_000);
    setAuthFeedback("Signed out of this browser. Ending your server session…");
    pending.promise = (async () => {
      try {
        const result = await apiJsonRequest("/api/support/logout", {
          method: "POST", auth: true, sessionToken: token, allowPhpFallback: false, signal: cancellation.signal,
        });
        if (result?.loggedOut !== true) throw new Error("Server sign-out was not confirmed.");
        if (current()) setAuthFeedback("You have been signed out. Your server session has ended.");
        return true;
      } catch {
        if (current()) setAuthFeedback("Signed out of this browser, but server sign-out could not be confirmed. The server session may remain active until it expires.", true);
        return false;
      } finally {
        window.clearTimeout(timeout);
        if (signOutPending === pending) signOutPending = null;
      }
    })();
    return pending.promise;
  };
  logoutButton?.addEventListener("click", signOutSupport);
  authSignoutButton?.addEventListener("click", signOutSupport);
  authRetryButton?.addEventListener("click", () => {
    roleRefreshRetries = 0;
    setSupportAuthState("checking");
    loadSupportOverview({ force: true });
  });

  window.addEventListener("abit-auth-change", () => {
    authFeedbackGeneration++;
    sessionGate.observeToken();
    loadSupportOverview();
    startSupportRefresh();
  });
  window.addEventListener("storage", event => {
    if (event.key !== authStorageKey && event.key !== null) return;
    authFeedbackGeneration++;
    // Queued storage events can describe A → B → A: always invalidate old work.
    sessionGate.observeToken({ force: true });
    renderSignedOut({ showLogin: false });
    loadSupportOverview();
    startSupportRefresh();
  });

  window.addEventListener("hashchange", () => {
    const user = readStoredAuthUser();
    if (user?.sessionToken && verifiedSupportUser && verifiedSessionToken === user.sessionToken) {
      syncSupportWorkspaceRoute(verifiedSupportUser);
      if (verifiedSupportAccess.isStaff) {
        const requested = parseSupportWorkspaceRoute(window.location.hash);
        activateSupportTab(requested.tab || verifiedSupportAccess.defaultTab, { historyMode: "replace" });
      }
    } else if (isDedicatedSupportHost && !window.location.hash.startsWith("#support-portal")) {
      window.history.replaceState(
        null,
        "",
        `${window.location.pathname}${window.location.search}#support-portal`
      );
    }
  });

  if (isDedicatedSupportHost && !window.location.hash) {
    window.history.replaceState(
      null,
      "",
      `${window.location.pathname}${window.location.search}#support-portal`
    );
  }

  activateSupportTab("dashboard");

  const refreshVisibleTime = () => {
    if (!document.hidden && activeSupportTabName === "time" && syncOperationsIdentity() && verifiedSupportAccess.canRecordTime)
      operationsController.refreshTime();
  };
  window.addEventListener("focus", refreshVisibleTime);
  window.addEventListener("online", () => {
    if (!document.hidden && getStoredAuthToken()) {
      loadSupportOverview({ silent: true });
      refreshVisibleTime();
    }
  });
  window.addEventListener("pagehide", () => { timerDisplayClock.stop(); stopTimeStateRefresh(); });

  window.addEventListener("pagehide", () => commandSpeech.abort());
  document.addEventListener("visibilitychange", () => { if (document.hidden) commandSpeech.abort(); });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) { timerDisplayClock.stop(); stopTimeStateRefresh(); }
    else {
      loadSupportOverview({ silent: true });
      refreshVisibleTime();
    }
  });

  // Static controls stay disabled until the submit handler and workspace listeners exist.
  // The HTML POST fallback also keeps credentials out of a native navigation URL.
  if (loginForm) {
    loginForm.dataset.supportLoginReady = "true";
    loginForm.querySelectorAll("[data-support-login-control]").forEach(control => { control.disabled = false; });
  }

  loadSupportOverview();
  startSupportRefresh();
}

const heroPhotoShowcase = document.querySelector("[data-photo-showcase]");
if (heroPhotoShowcase && !isDedicatedSupportHost) {
  const photoImage = heroPhotoShowcase.querySelector("[data-photo-image]");
  const quoteNode = heroPhotoShowcase.querySelector("[data-photo-title]");
  const autoRotateDelay = 60000;
  const unsplash = (id) => `https://images.unsplash.com/${id}?auto=format&fit=crop&w=3840&q=90`;

  const buildScenes = (quotes, photos) =>
    photos.map((photo, index) => ({
      quote: quotes[index % quotes.length],
      ...photo,
    }));

  const cosmosQuotes = [
    "Build with the patience of nature and the reach of the cosmos.",
    "Look farther than the brief; the strongest ideas arrive from deeper space.",
    "Scale begins when vision is bigger than the visible horizon.",
    "Every great platform starts as a signal in the dark.",
    "The future rewards teams that map new constellations.",
  ];
  const natureQuotes = [
    "Growth is quiet before it becomes visible; build the roots first.",
    "Nature scales through balance; systems should do the same.",
    "Durable progress is built like a forest: connected, resilient, alive.",
    "Let clarity move like water through every process.",
    "Strong foundations turn pressure into elevation.",
  ];
  const technologyQuotes = [
    "Turn signal into structure, and structure into momentum.",
    "The best platforms feel invisible because every team moves faster.",
    "Technology wins when it simplifies the work behind ambition.",
    "Build systems that think clearly when the business moves fast.",
    "Intelligence becomes useful when it reaches the workflow.",
  ];
  const businessQuotes = [
    "Great businesses align people, systems, and timing.",
    "Execution turns strategy into trust.",
    "A clear operating system gives every team more leverage.",
    "Better decisions compound faster than better intentions.",
    "When the workflow is clean, growth has room to move.",
  ];

  const cosmosPhotos = [
    {
      src: "https://www.nasa.gov/wp-content/uploads/2023/03/pillars_of_creation.jpg?w=3840",
      alt: "Hubble photograph of the Pillars of Creation in the Eagle Nebula",
    },
    { src: unsplash("photo-1462331940025-496dfbfc7564"), alt: "Deep space galaxy photograph" },
    { src: unsplash("photo-1446776811953-b23d57bd21aa"), alt: "Earth and space photography" },
    { src: unsplash("photo-1454789548928-9efd52dc4031"), alt: "Star field and cosmic dust photography" },
    { src: unsplash("photo-1465101162946-4377e57745c3"), alt: "Night sky full of stars" },
    { src: unsplash("photo-1464802686167-b939a6910659"), alt: "Milky Way galaxy night sky" },
    { src: unsplash("photo-1506318137071-a8e063b4bec0"), alt: "Cosmic sky and stars" },
    { src: unsplash("photo-1534796636912-3b95b3ab5986"), alt: "Milky Way above a natural horizon" },
    { src: unsplash("photo-1516339901601-2e1b62dc0c45"), alt: "Clear starry sky photography" },
    { src: unsplash("photo-1419242902214-272b3f66ee7a"), alt: "Space nebula and star photography" },
    { src: unsplash("photo-1538370965046-79c0d6907d47"), alt: "Astronomical sky photography" },
    { src: unsplash("photo-1543722530-d2c3201371e7"), alt: "Moon and night sky photography" },
    { src: unsplash("photo-1502134249126-9f3755a50d78"), alt: "Expansive cosmos and stars" },
  ];

  const naturePhotos = [
    { src: unsplash("photo-1500530855697-b586d89ba3ee"), alt: "Mountain lake landscape photography" },
    { src: unsplash("photo-1447752875215-b2761acb3c5d"), alt: "Dense forest nature photography" },
    { src: unsplash("photo-1470071459604-3b5ec3a7fe05"), alt: "Misty forest and mountain landscape" },
    { src: unsplash("photo-1506744038136-46273834b3fb"), alt: "Lake and mountain valley landscape" },
    { src: unsplash("photo-1469474968028-56623f02e42e"), alt: "Sunlit mountain nature scene" },
    { src: unsplash("photo-1433086966358-54859d0ed716"), alt: "Waterfall and lush nature photography" },
    { src: unsplash("photo-1470770841072-f978cf4d019e"), alt: "Blue mountain lake landscape" },
    { src: unsplash("photo-1500534314209-a25ddb2bd429"), alt: "Open desert and mountain landscape" },
    { src: unsplash("photo-1475924156734-496f6cac6ec1"), alt: "Golden natural landscape at sunset" },
    { src: unsplash("photo-1472214103451-9374bd1c798e"), alt: "Rolling green landscape photography" },
    { src: unsplash("photo-1493246507139-91e8fad9978e"), alt: "Forest path and natural greenery" },
    { src: unsplash("photo-1464822759023-fed622ff2c3b"), alt: "Snow mountain landscape photography" },
    { src: unsplash("photo-1483728642387-6c3bdd6c93e5"), alt: "Alpine mountain and lake photography" },
  ];

  const technologyPhotos = [
    { src: unsplash("photo-1518770660439-4636190af475"), alt: "Close-up circuit board technology photograph" },
    { src: unsplash("photo-1558494949-ef010cbdcc31"), alt: "Modern data center technology photography" },
    { src: unsplash("photo-1485827404703-89b55fcc595e"), alt: "Advanced robotics technology photography" },
    { src: unsplash("photo-1516116216624-53e697fedbea"), alt: "Futuristic technology infrastructure" },
    { src: unsplash("photo-1550751827-4bd374c3f58b"), alt: "Computer hardware and circuit technology" },
    { src: unsplash("photo-1451187580459-43490279c0fa"), alt: "Global network and digital technology" },
    { src: unsplash("photo-1535223289827-42f1e9919769"), alt: "Immersive virtual reality technology" },
    { src: unsplash("photo-1516321318423-f06f85e504b3"), alt: "Laptop technology in a modern workspace" },
    { src: unsplash("photo-1504384308090-c894fdcc538d"), alt: "Server and cloud infrastructure photography" },
    { src: unsplash("photo-1519389950473-47ba0277781c"), alt: "Development team working with technology" },
    { src: unsplash("photo-1498050108023-c5249f4df085"), alt: "Software code on a development screen" },
    { src: unsplash("photo-1531297484001-80022131f5a1"), alt: "Modern laptop technology close-up" },
  ];

  const businessPhotos = [
    { src: unsplash("photo-1507679799987-c73779587ccf"), alt: "Business professional in a modern city" },
    { src: unsplash("photo-1556761175-b413da4baf72"), alt: "Business team collaborating in a meeting" },
    { src: unsplash("photo-1552664730-d307ca884978"), alt: "Business team planning a project together" },
    { src: unsplash("photo-1521737604893-d14cc237f11d"), alt: "Business collaboration in a modern office" },
    { src: unsplash("photo-1517048676732-d65bc937f952"), alt: "Team discussion around a business table" },
    { src: unsplash("photo-1551836022-d5d88e9218df"), alt: "Business people working together" },
    { src: unsplash("photo-1520607162513-77705c0f0d4a"), alt: "Business architecture and corporate skyline" },
    { src: unsplash("photo-1486406146926-c627a92ad1ab"), alt: "Modern business skyscraper architecture" },
    { src: unsplash("photo-1497366811353-6870744d04b2"), alt: "Bright modern business office" },
    { src: unsplash("photo-1556761175-4b46a572b786"), alt: "Business meeting with documents and laptops" },
    { src: unsplash("photo-1556761175-5973dc0f32e7"), alt: "Professional business team in discussion" },
    { src: unsplash("photo-1556761175-129418cb2dfe"), alt: "Business strategy meeting photography" },
  ];

  const photoScenes = [
    ...buildScenes(cosmosQuotes, cosmosPhotos),
    ...buildScenes(natureQuotes, naturePhotos),
    ...buildScenes(technologyQuotes, technologyPhotos),
    ...buildScenes(businessQuotes, businessPhotos),
  ];

  let previousSceneIndex = -1;
  let sceneOrder = [];
  let autoRotateTimer = 0;
  let transitionToken = 0;
  let preloadImage = null;

  const shuffleSceneOrder = () => {
    sceneOrder = photoScenes.map((_, index) => index);
    for (let index = sceneOrder.length - 1; index > 0; index -= 1) {
      const randomIndex = Math.floor(Math.random() * (index + 1));
      [sceneOrder[index], sceneOrder[randomIndex]] = [sceneOrder[randomIndex], sceneOrder[index]];
    }
    if (sceneOrder[0] === previousSceneIndex && sceneOrder.length > 1) {
      [sceneOrder[0], sceneOrder[1]] = [sceneOrder[1], sceneOrder[0]];
    }
  };

  const choosePhotoScene = () => {
    if (sceneOrder.length === 0) {
      shuffleSceneOrder();
    }

    previousSceneIndex = sceneOrder.shift() ?? 0;
    return photoScenes[previousSceneIndex];
  };

  const preloadUpcomingPhoto = () => {
    if (sceneOrder.length === 0 || !("Image" in window)) {
      return;
    }

    const upcomingScene = photoScenes[sceneOrder[0]];
    preloadImage = new Image();
    preloadImage.src = upcomingScene.src;
  };

  const applyPhotoScene = (scene = choosePhotoScene()) => {
    if (quoteNode) {
      quoteNode.textContent = scene.quote;
    }
    if (!(photoImage instanceof HTMLImageElement)) {
      return;
    }

    const currentTransition = (transitionToken += 1);
    photoImage.classList.add("is-changing");
    const nextImage = new Image();
    nextImage.decoding = "async";
    nextImage.onload = () => {
      if (currentTransition !== transitionToken) {
        return;
      }
      photoImage.src = scene.src;
      photoImage.alt = scene.alt;
      window.requestAnimationFrame(() => {
        photoImage.classList.remove("is-changing");
      });
      preloadUpcomingPhoto();
    };
    nextImage.onerror = () => {
      if (currentTransition === transitionToken) {
        photoImage.classList.remove("is-changing");
      }
    };
    nextImage.src = scene.src;
  };

  const scheduleAutoRotate = () => {
    window.clearTimeout(autoRotateTimer);
    autoRotateTimer = window.setTimeout(() => {
      applyPhotoScene();
      scheduleAutoRotate();
    }, autoRotateDelay);
  };

  const advancePhoto = () => {
    applyPhotoScene();
    scheduleAutoRotate();
  };

  heroPhotoShowcase.addEventListener("click", advancePhoto);
  heroPhotoShowcase.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") {
      return;
    }
    event.preventDefault();
    advancePhoto();
  });
  applyPhotoScene();
  scheduleAutoRotate();
}

const contactForm = document.querySelector(".contact-form");
if (contactForm) {
  const captchaSlot = contactForm.querySelector("[data-math-captcha]");
  const captchaA = captchaSlot?.querySelector("[data-captcha-a]");
  const captchaB = captchaSlot?.querySelector("[data-captcha-b]");
  const captchaInput = captchaSlot?.querySelector("[data-captcha-input]");
  const captchaHint = captchaSlot?.querySelector("[data-captcha-hint]");
  const captchaRefresh = captchaSlot?.querySelector("[data-captcha-refresh]");
  const submitButton = contactForm.querySelector('button[type="submit"]');
  const formNote = contactForm.querySelector("[data-form-note]");
  const contactSubject = contactForm.querySelector('input[name="subject"]');
  const contactMessage = contactForm.querySelector('textarea[name="message"]');

  const watchedFields = Array.from(contactForm.querySelectorAll("input, textarea")).filter(
    (field) => field !== captchaInput && field.type !== "submit" && field.type !== "button"
  );

  const rand = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;

  let expectedAnswer = null;
  let isSolved = false;

  const setHint = (message, isError = false) => {
    if (!captchaHint) {
      return;
    }
    captchaHint.textContent = message;
    captchaHint.classList.toggle("is-error", isError);
  };

  const setFormNote = (message, isError = false) => {
    if (!formNote) {
      return;
    }
    formNote.textContent = message;
    formNote.classList.toggle("is-error", isError);
  };

  const updateSubmitState = () => {
    if (!submitButton || !captchaSlot) {
      return;
    }
    submitButton.disabled = !captchaSlot.hidden && !isSolved;
  };

  const generateCaptcha = () => {
    if (!captchaA || !captchaB || !captchaInput) {
      return;
    }
    const a = rand(2, 9);
    const b = rand(2, 9);
    expectedAnswer = a + b;
    isSolved = false;
    captchaA.textContent = String(a);
    captchaB.textContent = String(b);
    captchaInput.value = "";
    captchaInput.setAttribute("aria-invalid", "false");
    setHint("", false);
    updateSubmitState();
  };

  const validateCaptcha = () => {
    if (!captchaInput) {
      return;
    }

    const raw = captchaInput.value.trim();
    const value = Number.parseInt(raw, 10);

    if (!raw) {
      isSolved = false;
      captchaInput.setAttribute("aria-invalid", "false");
      setHint("", false);
      updateSubmitState();
      return;
    }

    if (!Number.isFinite(value) || expectedAnswer === null) {
      isSolved = false;
      captchaInput.setAttribute("aria-invalid", "true");
      setHint("Numbers only.", true);
      updateSubmitState();
      return;
    }

    if (value === expectedAnswer) {
      isSolved = true;
      captchaInput.setAttribute("aria-invalid", "false");
      setHint("Verified.", false);
    } else {
      isSolved = false;
      captchaInput.setAttribute("aria-invalid", "true");
      setHint("Incorrect. Try again or click New.", true);
    }

    updateSubmitState();
  };

  const updateCaptchaVisibility = () => {
    if (!captchaSlot || !captchaInput) {
      return;
    }

    const hasUserInput = watchedFields.some((field) => field.value.trim().length > 0);
    if (hasUserInput) {
      if (captchaSlot.hidden) {
        captchaSlot.hidden = false;
        captchaInput.disabled = false;
        generateCaptcha();
      }
    } else {
      captchaSlot.hidden = true;
      captchaInput.disabled = true;
      captchaInput.value = "";
      expectedAnswer = null;
      isSolved = false;
      setHint("", false);
    }

    updateSubmitState();
  };

  watchedFields.forEach((field) => field.addEventListener("input", updateCaptchaVisibility));
  captchaInput?.addEventListener("input", validateCaptcha);
  captchaRefresh?.addEventListener("click", () => {
    generateCaptcha();
    captchaInput?.focus();
  });

  contactForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    updateCaptchaVisibility();
    if ((captchaSlot && !captchaSlot.hidden) && !isSolved) {
      setHint("Please solve the verification question.", true);
      captchaInput?.focus();
      setFormNote("Please complete verification first.", true);
      return;
    }

    const endpoint = contactForm.getAttribute("action");
    if (!endpoint || !submitButton) {
      return;
    }

    try {
      submitButton.disabled = true;
      setFormNote("Sending message...", false);

      const formData = new FormData(contactForm);
      formData.append("_subject", formData.get("subject") || "New contact inquiry");
      formData.append("_template", "table");

      const response = await fetch(endpoint, {
        method: "POST",
        headers: { Accept: "application/json" },
        body: formData,
      });

      if (!response.ok) {
        throw new Error("Submit failed");
      }

      const payload = await response.json().catch(() => null);
      const isAccepted = payload?.success === true;
      if (!isAccepted) {
        const reason =
          payload?.message ||
          "Request was received but delivery is not active yet. Please verify mailbox first.";
        throw new Error(reason);
      }

      contactForm.reset();
      captchaSlot.hidden = true;
      captchaInput?.setAttribute("aria-invalid", "false");
      expectedAnswer = null;
      isSolved = false;
      setHint("", false);
      setFormNote("Message accepted. Please check inbox and spam.", false);
      updateSubmitState();
    } catch (error) {
      const message =
        error instanceof Error && error.message
          ? error.message
          : "Unable to send right now. Please try again in a moment.";
      setFormNote(message, true);
    } finally {
      submitButton.disabled = false;
    }
  });

  updateCaptchaVisibility();

  Array.from(document.querySelectorAll('.product-card .product-cta[href="#contact"]')).forEach(
    (link) => {
      link.addEventListener("click", () => {
        const card = link.closest(".product-card");
        const productName = card?.querySelector("h3")?.textContent?.trim() || "ABiT product";
        if (contactSubject instanceof HTMLInputElement) {
          contactSubject.value = `Demo request: ${productName}`;
        }
        if (contactMessage instanceof HTMLTextAreaElement) {
          contactMessage.value = `I would like to schedule a demo for ${productName}. Please share availability, pricing, and implementation details.`;
        }
        updateCaptchaVisibility();
        setFormNote(`Demo request prepared for ${productName}.`, false);

        window.setTimeout(() => {
          contactSubject?.focus({ preventScroll: true });
        }, 450);
      });
    }
  );
}
