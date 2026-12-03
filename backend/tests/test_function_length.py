"""
Guard: no backend function is longer than 50 lines of code.

CLAUDE.md caps every function at 50 lines of code (ideally 20-30). This test
counts them the way the frontend's ESLint rule (max-lines-per-function with
skipBlankLines and skipComments, frontend/lintRules.js) does, so both stacks
hold the same limit:

  * a function spans from its ``def`` line to its last line (decorators
    above it are not part of it);
  * blank lines, comment-only lines and docstrings do not count;
  * a nested function's lines count toward the function it sits in, as an
    inner function's lines do in ESLint.

Test functions are checked too: a long test is split into named steps.
"""

import ast
import io
import tokenize

from tests.test_docstring_style import docstring_nodes
from tests.test_naming import BACKEND_DIR, backend_python_files

# CLAUDE.md: "Each function should be no more than 50 lines of code".
MAX_CODE_LINES_PER_FUNCTION = 50

FUNCTION_NODES = (ast.FunctionDef, ast.AsyncFunctionDef)

# Tokens that carry no code: comments, line breaks and indentation changes.
NON_CODE_TOKENS = {
    tokenize.COMMENT,
    tokenize.NL,
    tokenize.NEWLINE,
    tokenize.INDENT,
    tokenize.DEDENT,
    tokenize.ENDMARKER,
    tokenize.ENCODING,
}


def code_line_numbers(source: str) -> set[int]:
    """
    Find the lines of a module that hold code.

    A token spanning several lines (a triple-quoted string) makes each of
    them a code line, as a multi-line template literal does in ESLint.

    :param source: the module's source text.
    :returns: the 1-based numbers of the lines holding at least one token
        that is not a comment, a line break or an indentation change.
    """
    line_numbers: set[int] = set()
    for token in tokenize.generate_tokens(io.StringIO(source).readline):
        if token.type in NON_CODE_TOKENS:
            continue
        first_line, last_line = token.start[0], token.end[0]
        line_numbers.update(range(first_line, last_line + 1))
    return line_numbers


def docstring_line_numbers(tree: ast.Module) -> set[int]:
    """
    Find the lines every docstring of a module covers.

    :param tree: the parsed module.
    :returns: the 1-based numbers of every docstring's lines.
    """
    line_numbers: set[int] = set()
    for docstring in docstring_nodes(tree):
        last_line = docstring.end_lineno or docstring.lineno
        line_numbers.update(range(docstring.lineno, last_line + 1))
    return line_numbers


def function_code_line_count(
    function: ast.FunctionDef | ast.AsyncFunctionDef, code_lines: set[int]
) -> int:
    """
    Count a function's lines of code.

    :param function: the parsed function definition.
    :param code_lines: the module's code lines, docstrings already removed.
    :returns: how many of the function's lines, from ``def`` to its last
        line, are code lines.
    """
    last_line = function.end_lineno or function.lineno
    return len(code_lines & set(range(function.lineno, last_line + 1)))


def overlong_functions_in_source(source: str, label: str) -> list[str]:
    """
    List the functions of one module that are over the limit.

    :param source: the module's source text.
    :param label: how to name the module in the report (its path).
    :returns: one "<label>:<line> <name> has <n> lines of code" entry per
        function over MAX_CODE_LINES_PER_FUNCTION.
    """
    tree = ast.parse(source)
    code_lines = code_line_numbers(source) - docstring_line_numbers(tree)
    offenders = []
    for node in ast.walk(tree):
        if not isinstance(node, FUNCTION_NODES):
            continue
        line_count = function_code_line_count(node, code_lines)
        if line_count > MAX_CODE_LINES_PER_FUNCTION:
            offenders.append(
                f"{label}:{node.lineno} {node.name} has {line_count} lines "
                "of code"
            )
    return offenders


def function_source(body_line_count: int, *, padding: str = "") -> str:
    """
    Write a module with one function of a chosen number of code lines.

    :param body_line_count: how many assignment lines the body has (the
        function then has one more line of code: its ``def``).
    :param padding: text put between the body's lines, e.g. blank lines or
        comments, which must not be counted.
    :returns: the module's source text.
    """
    body = padding.join(
        f"    value_{index} = {index}\n" for index in range(body_line_count)
    )
    return f'def sample():\n    """\n    Docstring.\n    """\n{body}'


def test_found_backend_files():
    """
    Guard against a wrong path silently checking nothing.
    """
    assert BACKEND_DIR.joinpath("main.py") in backend_python_files()


def test_every_function_is_at_most_fifty_lines_of_code():
    offenders = []
    for path in backend_python_files():
        offenders += overlong_functions_in_source(
            path.read_text(encoding="utf-8"),
            str(path.relative_to(BACKEND_DIR)),
        )
    assert offenders == [], (
        f"Split functions longer than {MAX_CODE_LINES_PER_FUNCTION} lines "
        "of code:\n" + "\n".join(offenders)
    )


def test_allows_exactly_fifty_lines_of_code():
    source = function_source(MAX_CODE_LINES_PER_FUNCTION - 1)
    assert overlong_functions_in_source(source, "sample.py") == []


def test_reports_fifty_one_lines_of_code():
    source = function_source(MAX_CODE_LINES_PER_FUNCTION)
    assert overlong_functions_in_source(source, "sample.py") == [
        "sample.py:1 sample has 51 lines of code"
    ]


def test_skips_blank_lines_comments_and_docstrings():
    padded_with_blank_lines = function_source(
        MAX_CODE_LINES_PER_FUNCTION - 1, padding="\n"
    )
    padded_with_comments = function_source(
        MAX_CODE_LINES_PER_FUNCTION - 1, padding="    # a comment\n"
    )
    assert overlong_functions_in_source(padded_with_blank_lines, "a.py") == []
    assert overlong_functions_in_source(padded_with_comments, "b.py") == []


def test_counts_every_line_of_a_multi_line_string():
    long_string = "\n".join(["    text = '''"] + ["line"] * 60 + ["'''"])
    source = f"def sample():\n{long_string}\n"
    assert overlong_functions_in_source(source, "sample.py") == [
        "sample.py:1 sample has 63 lines of code"
    ]


def test_counts_a_nested_function_toward_its_outer_function():
    inner = "\n".join(["        value = 1"] * MAX_CODE_LINES_PER_FUNCTION)
    source = f"def outer():\n    def inner():\n{inner}\n    return inner\n"
    offenders = overlong_functions_in_source(source, "sample.py")
    assert [entry.split(" ")[1] for entry in offenders] == ["outer", "inner"]
