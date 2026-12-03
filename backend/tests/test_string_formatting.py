"""
Guard: backend strings are built with f-strings only.

The project uses f-strings, never printf-style placeholders or str.format().
ruff's UP031 and UP032 already refuse ``"..." % value`` and
``"...".format(value)``; this test also refuses the logging form, where the
placeholders are filled from extra arguments (``logger.info("%s", value)``),
which ruff does not check. It fails when

  * a string literal is formatted with ``%``;
  * a string literal's ``.format()`` or ``.format_map()`` is called; or
  * a logger call passes arguments after its message.

Templates that a library fills in itself (the logging.basicConfig format,
strftime date codes) are not formatting calls in our code, so they are not
affected.
"""

import ast

from tests.test_naming import BACKEND_DIR, backend_python_files

# Methods that fill placeholders in the string they are called on.
FORMAT_METHODS = {"format", "format_map"}

# Logger methods that take a message (and, in printf style, its arguments).
LOGGING_METHODS = {
    "debug",
    "info",
    "warning",
    "error",
    "exception",
    "critical",
    "log",
}

# logger.log takes the level first, then the message.
LEVEL_FIRST_METHOD = "log"

# Names a logger is bound to in this codebase (module-level and imported).
LOGGER_NAMES = {"logger", "logging"}


def is_string_literal(node: ast.AST) -> bool:
    """
    Check whether an expression is a plain string literal.

    :param node: a parsed expression.
    :returns: True for a str constant.
    """
    return isinstance(node, ast.Constant) and isinstance(node.value, str)


def is_logger_call_with_arguments(call: ast.Call) -> bool:
    """
    Check whether a call is logger.<level>(message, *arguments).

    :param call: a parsed call.
    :returns: True when it passes positional arguments after the message.
    """
    function = call.func
    if not (
        isinstance(function, ast.Attribute)
        and function.attr in LOGGING_METHODS
        and isinstance(function.value, ast.Name)
        and function.value.id in LOGGER_NAMES
    ):
        return False
    message_position = 1 if function.attr == LEVEL_FIRST_METHOD else 0
    return len(call.args) > message_position + 1


def formatting_problem(node: ast.AST) -> str | None:
    """
    Explain why a node builds a string without an f-string.

    :param node: any parsed node.
    :returns: what is wrong, or None when the node is fine.
    """
    if (
        isinstance(node, ast.BinOp)
        and isinstance(node.op, ast.Mod)
        and is_string_literal(node.left)
    ):
        return "printf-style % formatting"
    if not isinstance(node, ast.Call):
        return None
    function = node.func
    if (
        isinstance(function, ast.Attribute)
        and function.attr in FORMAT_METHODS
        and is_string_literal(function.value)
    ):
        return f"str.{function.attr}()"
    if is_logger_call_with_arguments(node):
        return "logging placeholders filled from arguments"
    return None


def formatting_problems_in_source(source: str, label: str) -> list[str]:
    """
    List every non-f-string formatting in one module.

    :param source: the module's source text.
    :param label: how to name the module in the report (its path).
    :returns: one "<label>:<line> <problem>" entry per offending node.
    """
    return [
        f"{label}:{node.lineno} {problem}"
        for node in ast.walk(ast.parse(source))
        # Formatting is always an expression (a % or a call), which has a line.
        if isinstance(node, ast.expr) and (problem := formatting_problem(node))
    ]


def test_found_backend_files():
    """
    Guard against a wrong path silently checking nothing.
    """
    assert BACKEND_DIR.joinpath("main.py") in backend_python_files()


def test_every_string_is_built_with_an_f_string():
    offenders = []
    for path in backend_python_files():
        offenders += formatting_problems_in_source(
            path.read_text(encoding="utf-8"),
            str(path.relative_to(BACKEND_DIR)),
        )
    assert offenders == [], "Use f-strings:\n" + "\n".join(offenders)


def test_reports_percent_formatting():
    source = 'message = "hello %s" % name\n'
    assert formatting_problems_in_source(source, "sample.py") == [
        "sample.py:1 printf-style % formatting"
    ]


def test_reports_format_and_format_map():
    source = (
        'first = "hello {}".format(name)\n'
        'second = "hello {name}".format_map(values)\n'
    )
    assert formatting_problems_in_source(source, "sample.py") == [
        "sample.py:1 str.format()",
        "sample.py:2 str.format_map()",
    ]


def test_reports_logging_placeholders_with_arguments():
    source = (
        'logger.info("imported %d events", count)\n'
        'logger.log(logging.INFO, "imported %d events", count)\n'
    )
    assert formatting_problems_in_source(source, "sample.py") == [
        "sample.py:1 logging placeholders filled from arguments",
        "sample.py:2 logging placeholders filled from arguments",
    ]


def test_allows_f_strings_templates_and_arithmetic():
    source = (
        'logger.info(f"imported {count} events")\n'
        'logger.log(logging.INFO, f"imported {count} events")\n'
        'logger.exception("expiry sweep failed")\n'
        'DATE_FORMAT = "%Y-%m-%d"\n'
        "logging.basicConfig(format=LOG_FORMAT)\n"
        "remainder = total % size\n"
    )
    assert formatting_problems_in_source(source, "sample.py") == []
