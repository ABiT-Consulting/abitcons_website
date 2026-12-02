"""Run only in a NEW owner-operated bench console for the existing erp.abit.ai site.
Reads effective hooks/controllers/source identity. No document mutations or hook invocation.
String/bytes literals and comments are not disclosed in captured source bodies.
"""
import ast
import copy
import hashlib
import inspect
import json
import marshal
import re
import socket
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit

import frappe
from frappe.model.base_document import get_controller

TARGET = "erp.abit.ai"
DOCTYPES = ("ToDo", "Task", "Comment", "DocShare", "Notification Log", "Document Follow")
METHODS = ("insert", "save", "_save", "validate", "validate_share", "before_insert",
           "after_insert", "before_save", "on_update", "on_change", "on_trash",
           "after_delete", "update_in_reference", "add_assign_comment",
           "add_comment", "notify_update", "run_method", "run_notifications")
ROUTES = (
    "frappe.api.v1.create_doc", "frappe.api.v1.update_doc",
    "frappe.client.insert", "frappe.client.save", "frappe.client.set_value",
    "frappe.desk.form.assign_to.add", "frappe.desk.form.assign_to.remove",
    "frappe.desk.form.assign_to.set_status", "frappe.desk.form.assign_to.notify_assignment",
    "frappe.share.add", "frappe.share.add_docshare", "frappe.share.notify_assignment",
    "frappe.desk.notifications.notify_mentions",
    "frappe.desk.doctype.notification_log.notification_log.enqueue_create_notification",
    "frappe.desk.doctype.notification_log.notification_log.send_notification_email",
    "frappe.desk.form.document_follow.send_document_follow_mails",
    "frappe.desk.form.document_follow.get_comments",
)
SYMBOL = re.compile(r"^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)+$")
SAFE_STRINGS = set(DOCTYPES) | {
    "*", "Open", "Closed", "Cancelled", "Assigned", "Assignment Completed", "Shared",
    "Assignment", "Mention", "All", "System Manager", "read", "write", "create", "share",
    "name", "doctype", "allocated_to", "assigned_by", "reference_type", "reference_name",
    "reference_doctype", "status", "_assign", "notify", "notify_by_email", "enabled",
    "doc_events", "override_doctype_class", "extend_doctype_class",
    "override_whitelisted_methods", "before_insert", "after_insert", "before_save",
    "on_update", "on_change", "on_trash", "after_delete", "validate", "validate_share",
    "agov_legacy_dispatch_blocked", "custom_agentic_governance_enabled",
    "custom_agentic_managed", "custom_ai_project_srs",
}
sha = lambda value: hashlib.sha256(value).hexdigest()


class RedactConstants(ast.NodeTransformer):
    def visit_Constant(self, node):
        value = node.value
        if isinstance(value, str) and value not in SAFE_STRINGS:
            value = "<redacted-string sha256=" + sha(value.encode()) + ">"
        elif isinstance(value, bytes):
            value = "<redacted-bytes sha256=" + sha(value) + ">"
        elif isinstance(value, (int, float, complex)) and not isinstance(value, bool) and value not in (0, 1, 2):
            value = "<redacted-number sha256=" + sha(repr(value).encode()) + ">"
        return ast.copy_location(ast.Constant(value=value), node)


def git_read(directory, *args):
    result = subprocess.run(
        ["git", "--no-optional-locks", "-C", str(directory), *args],
        check=False, capture_output=True, text=True, timeout=10,
    )
    return result.stdout.strip() if result.returncode == 0 else None


def collect_support_native_todo_hooks():
    report = {
        "targetHost": TARGET, "collectedAtUtc": datetime.now(timezone.utc).isoformat(),
        "readOnly": True, "nativeMutationPerformed": False, "notificationContractEstablished": False,
        "host": socket.gethostname(), "workingDirectory": str(Path.cwd().resolve()),
        "site": getattr(frappe.local, "site", None),
        "sitePath": str(Path(frappe.get_site_path()).resolve()),
        "configuredDatabaseEngine": frappe.conf.get("db_type"),
        "databaseDriverClass": type(frappe.db).__module__ + "." + type(frappe.db).__qualname__,
        "configuredHostName": urlsplit(frappe.conf.get("host_name") or "").hostname,
        "ownerMustConfirmHostToSiteBinding": True,
        "sourceLiteralsRedacted": True, "apps": [], "controllers": {},
        "hooks": {}, "callables": {}, "sourceFiles": {}, "errors": [],
    }
    files = {}
    callable_ids = {}

    def error(stage, exc):
        # Never echo an unresolved hook value or exception message into the report.
        report["errors"].append({"stage": stage.split(":",1)[0],
                                 "identitySha256": sha(stage.encode()), "errorType": type(exc).__name__})

    def source_file(path):
        path = str(Path(path).resolve())
        if path not in files:
            p = Path(path)
            if not p.is_file() or p.stat().st_size > 10 * 1024 * 1024:
                raise ValueError("Source file unavailable or exceeds the read bound")
            data = p.read_bytes()
            files[path] = data
            report["sourceFiles"][path] = {"sha256": sha(data), "bytes": len(data)}
        return path, files[path]

    def callable_record(value):
        value = getattr(value, "__func__", value)
        code = getattr(value, "__code__", None)
        identity = (getattr(value, "__module__", ""), getattr(value, "__qualname__", ""),
                    getattr(code, "co_filename", ""), getattr(code, "co_firstlineno", None))
        if identity in callable_ids:
            return callable_ids[identity]
        key = "::".join(str(part) for part in identity)
        callable_ids[identity] = key
        item = {"module": identity[0], "qualifiedName": identity[1],
                "firstLine": identity[3], "sourceAvailable": False}
        report["callables"][key] = item
        try:
            if code is None:
                raise TypeError("Native/builtin callable needs separate owner review")
            path, data = source_file(code.co_filename)
            item["sourceFile"] = path
            item["codeSha256"] = sha(marshal.dumps(code))
            tree = ast.parse(data.decode("utf-8"))
            candidates = []
            for node in ast.walk(tree):
                if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    continue
                first = min([node.lineno] + [d.lineno for d in node.decorator_list])
                if node.name == code.co_name and first <= code.co_firstlineno <= node.end_lineno:
                    candidates.append(node)
            if not candidates:
                raise ValueError("Could not bind callable to its source function")
            node = min(candidates, key=lambda candidate: candidate.end_lineno - candidate.lineno)
            item["sourceStartLine"], item["sourceEndLine"] = node.lineno, node.end_lineno
            item["sanitizedBody"] = ast.unparse(ast.fix_missing_locations(
                RedactConstants().visit(copy.deepcopy(node))))
            item["sourceAvailable"] = True
            wrapped = getattr(value, "__wrapped__", None)
            if wrapped is not None and wrapped is not value:
                item["wrappedCallable"] = callable_record(wrapped)
        except Exception as exc:
            error("callable:" + key, exc)
        return key

    def symbol_record(symbol):
        if not isinstance(symbol, str) or not SYMBOL.fullmatch(symbol):
            raise ValueError("Unexpected hook symbol")
        value = frappe.get_attr(symbol)
        if callable(value) and not inspect.isclass(value):
            return {"symbol": symbol, "callable": callable_record(value)}
        if inspect.isclass(value):
            path = inspect.getsourcefile(value)
            source_file(path)
            return {"symbol": symbol, "class": value.__module__ + "." + value.__qualname__,
                    "sourceFile": str(Path(path).resolve())}
        raise TypeError("Hook symbol is not a callable or class")

    def symbols(value):
        if isinstance(value, str):
            return [value]
        if isinstance(value, (tuple, list)):
            return [symbol for child in value for symbol in symbols(child)]
        raise TypeError("Unsupported effective hook entry type")

    previous_bytecode = sys.dont_write_bytecode
    previous_read_only = frappe.flags.read_only
    try:
        sys.dont_write_bytecode = True
        # A fresh console is required: discard only its empty initial transaction.
        # Use the supported framework read-only transaction on the installed DB engine.
        frappe.db.sql("ROLLBACK")
        frappe.flags.read_only = True
        frappe.db.begin(read_only=True)
        report["readOnlyTransactionStarted"] = True
        installed = frappe.get_installed_apps()
        for app in installed:
            try:
                package_path = Path(frappe.get_app_path(app)).resolve()
                root = git_read(package_path, "rev-parse", "--show-toplevel")
                item = {"app": app, "packagePath": str(package_path), "repository": root,
                        "commit": git_read(package_path, "rev-parse", "HEAD")}
                hooks_file = package_path / "hooks.py"
                if hooks_file.is_file():
                    path, _ = source_file(hooks_file)
                    item["hooksSourceFile"] = path
                    item["hooksLocalStatus"] = git_read(package_path, "status", "--porcelain", "--", str(hooks_file))
                report["apps"].append(item)
            except Exception as exc:
                error("app:" + str(app), exc)

        doc_events = frappe.get_doc_hooks()
        for doctype in ("*",) + DOCTYPES:
            selected = doc_events.get(doctype, {})
            report["hooks"].setdefault("doc_events", {})[doctype] = {}
            for event, values in selected.items():
                entries = []
                for symbol in symbols(values):
                    try:
                        entries.append(symbol_record(symbol))
                    except Exception as exc:
                        error("doc_event:" + str(symbol), exc)
                report["hooks"]["doc_events"][doctype][event] = entries

        for kind in ("override_doctype_class", "extend_doctype_class", "override_whitelisted_methods"):
            configured = frappe.get_hooks(kind, {})
            selected = {key: value for key, value in configured.items()
                        if key in DOCTYPES or kind == "override_whitelisted_methods" and
                        (key in ROUTES or any(part in key.lower() for part in ("assign", "insert", "save", "share")))}
            report["hooks"][kind] = {}
            for key, values in selected.items():
                if kind == "override_whitelisted_methods" and not SYMBOL.fullmatch(key):
                    error("override_key", ValueError()); continue
                entries = []
                for symbol in symbols(values):
                    try:
                        entries.append(symbol_record(symbol))
                    except Exception as exc:
                        error(kind + ":" + str(symbol), exc)
                report["hooks"][kind][key] = entries

        for doctype in DOCTYPES:
            try:
                controller = get_controller(doctype)
                item = {"resolvedClass": controller.__module__ + "." + controller.__qualname__,
                        "mro": [], "methods": {}}
                for cls in controller.__mro__:
                    path = inspect.getsourcefile(cls) if cls is not object else None
                    if path:
                        source_file(path)
                        item["mro"].append({"class": cls.__module__ + "." + cls.__qualname__,
                                            "sourceFile": str(Path(path).resolve())})
                for method in METHODS:
                    value = getattr(controller, method, None)
                    if callable(value):
                        item["methods"][method] = callable_record(value)
                report["controllers"][doctype] = item
            except Exception as exc:
                error("controller:" + doctype, exc)

        report["nativeRoutes"] = []
        for symbol in ROUTES:
            try:
                report["nativeRoutes"].append(symbol_record(symbol))
            except Exception as exc:
                error("native_route:" + symbol, exc)
    except Exception as exc:
        error("collector", exc)
    finally:
        try:
            frappe.db.sql("ROLLBACK")
        except Exception as exc:
            error("read_only_rollback", exc)
        frappe.flags.read_only = previous_read_only
        sys.dont_write_bytecode = previous_bytecode
    report["collectionComplete"] = not report["errors"]
    print("BEGIN_SUPPORT_NATIVE_TODO_HOOK_REPORT")
    print(json.dumps(report, ensure_ascii=False, indent=2))
    print("END_SUPPORT_NATIVE_TODO_HOOK_REPORT")


collect_support_native_todo_hooks()
