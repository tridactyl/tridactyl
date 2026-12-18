#!/usr/bin/env python3
"""Force reflection upon an unwilling world.

Processes a single excmds.ts to produce a background and content version.

Objectives:
     Remove duplication of everything in excmds_content.ts
     Be kinder to the type checker
     Forward command arguments between content and background scripts

Caveats:
    Function statements must match existing style:
        signature on a single line, ending with {
        no other statement on the same line as the end brace

"""

import re
import textwrap

class Signature:
    """Extract the function name and arguments for a messaging shim."""
    def __init__(self, raw):
        self.raw = raw

        namematch = re.match(r".*function\s+([^(]+)", raw)
        self.name = namematch.groups()[0].strip()

        # Assume the final ) on the line ends the parameter list.
        params_list = raw[namematch.end()+1:raw.rindex(')')].split(',')
        self.params = [re.split(r"[?:=]", p, maxsplit=1)[0].strip() for p in params_list if p.strip()]


def get_block(lines):
    """next(lines) contains an open brace: return all the lines up to close brace.

    Moves the lines iterator, so useful for consuming a block.

    """
    brace_balance = 0
    block = ""
    while True:
        current_line = next(lines)
        brace_balance += current_line.count('{')
        brace_balance -= current_line.count('}')
        block += current_line
        if brace_balance == 0:
            return block


def content(lines, context):
    "Extract signature and, if context==background, replace function with a shim."

    block = get_block(lines)
    if context == "content":
        return block

    sig = Signature(block.split('\n')[0])
    message_params = ", ".join(sig.params)
    return textwrap.dedent("""\
               {sig.raw}
                   logger.debug("shimming excmd {sig.name} from background to content")
                   return Messaging.messageActiveTab(
                       "excmd_content",
                       "{sig.name}",
                       [{message_params}],
                   )
               }}\n""".format(**locals()))


def background(lines, context):
    "Extract signature and, if context==content, replace function with a shim."

    block = get_block(lines)
    if context == "background":
        return block

    sig = Signature(block.split('\n')[0])
    message_params = ", ".join(sig.params)
    return textwrap.dedent("""\
               {sig.raw}
                   logger.debug("shimming excmd {sig.name} from content to background")
                   return Messaging.message(
                       "excmd_background",
                       "{sig.name}",
                       {message_params}
                   )
               }}\n""".format(**locals()))

def omit_helper_func_factory(desired_context):
    "Consume this block if context isn't what we want"
    def inner(lines, context):
        if context != desired_context:
            # Consume this block
            get_block(lines)
        return ""

    return inner


def omit_line_factory(desired_context):
    def inner(lines, context):
        if context != desired_context:
            next(lines)
        return ""

    return inner


def main():
    """Iterate over the file, dispatching to appropriate macro handlers."""

    macros = {
            "content": content,
            "background": background,
            "both": lambda lines, context: next(lines),
            "content_helper": omit_helper_func_factory("content"),
            "background_helper": omit_helper_func_factory("background"),
            "content_omit_line": omit_line_factory("content"),
            "background_omit_line": omit_line_factory("background"),
            }

    for context in ("background", "content"):
        with open("src/excmds.ts", encoding="utf-8") as source:
            output = PRELUDE
            lines = iter(source)
            for line in lines:
                if line.startswith("//#"):
                    macrocmd = line[3:].strip()
                    if macrocmd in macros:
                        output += macros[macrocmd](lines, context)
                    else:
                        raise Exception("Unknown macrocmd! {macrocmd}".format(**locals()))
                else:
                    output += line
            # print(output.rstrip())
            with open("src/.excmds_{context}.generated.ts".format(**locals()), "w", encoding="utf-8") as sink:
                print(output.rstrip(), file=sink)


PRELUDE = "/* Generated from excmds.ts. Don't edit this file! */"
main()
