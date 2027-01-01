"""Do the tests see a mistake? This changes the contracts on purpose, one small change at a time, and runs the tests.
A change that no test sees is a survivor: a rule that nobody checks, or a change that changes nothing.

    python3 -I research/mutation.py list
    python3 -I research/mutation.py run [workers] [part of a file name ...]
    python3 -I research/mutation.py score

It works in a copy under the temporary folder: the repository is never touched. Results are kept there too, so a run that
was stopped goes on where it was. A full run takes hours. Needs `forge` and the dependencies of `contracts/`.
"""
import collections
import json
import os
import queue
import re
import shutil
import subprocess
import sys
import tempfile
import threading

REPO = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "contracts")
WORK = os.path.join(tempfile.gettempdir(), "filigrane-mutation")
OUT = os.path.join(WORK, "results.jsonl")

# The same program, compiled with almost no optimisation: minutes become seconds.
LIGHT = """
[profile.default.optimizer_details]
peephole = true
inliner = false
jumpdestRemover = true
orderLiterals = false
deduplicate = false
cse = false
constantOptimizer = false
yul = true
[profile.default.optimizer_details.yulDetails]
stackAllocation = true
optimizerSteps = ""
"""

SWAPS = [
    (r"(?<![<>=!])>=(?!=)", ">"), (r"(?<![<>=!])<=(?!=)", "<"), (r"(?<=\s)>(?=\s)", ">="), (r"(?<=\s)<(?=\s)", "<="),
    (r"==", "!="), (r"!=", "=="), (r"(?<=\s)\+(?=\s)", "-"), (r"(?<=\s)-(?=\s)", "+"), (r"(?<=\s)\*(?=\s)", "/"),
    (r"(?<=\s)/(?=\s)", "*"), (r"(?<=\s)%(?=\s)", "/"), (r"&&", "||"), (r"\|\|", "&&"), (r"\+=", "-="), (r"-=", "+="),
    (r"\+\+", "--"), (r"FHE\.le\(", "FHE.lt("), (r"FHE\.lt\(", "FHE.le("), (r"FHE\.ge\(", "FHE.gt("),
    (r"FHE\.gt\(", "FHE.ge("), (r"FHE\.min\(", "FHE.max("), (r"FHE\.max\(", "FHE.min("), (r"FHE\.add\(", "FHE.sub("),
    (r"FHE\.sub\(", "FHE.add("), (r"FHE\.and\(", "FHE.or("), (r"FHE\.or\(", "FHE.and("), (r"Math\.min\(", "Math.max("),
    (r"Math\.max\(", "Math.min("), (r"\btrue\b", "false"), (r"\bfalse\b", "true"),
]
# A whole statement that is taken out: a check, a right to read, an event, a value that is written.
STATEMENT = re.compile(
    r"^\s*(require\(|FHE\.(allow|makePublicly)|Book\.\w+\(|_\w+\(|delete |\w[\w\.\[\]\(\)]* (\+|-)?= |emit |return;)")
GUARD = re.compile(r"\b(nonReentrant|only\w+)\b")
ACCOUNTS = "test/{PostQuantumAccount,Recovery,SignedAccount}.t.sol"
SLOW = "Model|Limits|TwoAmounts|Pack|Snapshot|PostQuantum|Recovery|SignedAccount"


def bare(line):
    return re.sub(r"//.*", "", line)


def sources():
    yield from ("src/FiligraneFactory.sol", "src/FiligraneVault.sol")
    for folder in ("src/lib", "src/account"):
        for name in sorted(os.listdir(os.path.join(REPO, folder))):
            if name.endswith(".sol"):
                yield f"{folder}/{name}"


def changes():
    """(file, first line, last line, new text, kind), lines counted from 0."""
    for path in sources():
        lines = open(os.path.join(REPO, path)).read().split("\n")
        for n, line in enumerate(lines):
            text = bare(line)
            start = text.strip()
            if not start or start.startswith(("*", "/*", "import", "pragma", "error", "event", "using")):
                continue
            code = re.sub(r'"[^"]*"', lambda m: "~" * len(m.group()), text)
            for rule, new in SWAPS:
                for m in re.finditer(rule, code):
                    yield path, n, n, line[:m.start()] + new + line[m.end():], "op"
            if STATEMENT.match(code):
                end = n
                while end < len(lines) and not bare(lines[end]).rstrip().endswith(";") and end - n < 12:
                    end += 1
                whole = "".join(bare(x) for x in lines[n:end + 1]).rstrip()
                if whole.endswith(";") and "{" not in whole:
                    yield path, n, end, "", "drop"
            for m in GUARD.finditer(code):
                if "modifier" not in code and "function" not in code.split(m.group())[0][-9:]:
                    yield path, n, n, line[:m.start()] + line[m.end():], "modifier"
            m = re.search(r"constant \w+ = (\d[\d_]*)( days| hours| minutes)?;", code)
            if m:
                more = str(int(m.group(1).replace("_", "")) + 1)
                yield path, n, n, line[:m.start(1)] + more + line[m.end(1):], "const"


def copy(k):
    """One copy of the contracts for each worker."""
    place = os.path.join(WORK, f"copy{k}")
    os.makedirs(place, exist_ok=True)
    for folder in ("src", "test", "script"):
        shutil.rmtree(os.path.join(place, folder), ignore_errors=True)
        shutil.copytree(os.path.join(REPO, folder), os.path.join(place, folder))
    if not os.path.exists(os.path.join(place, "dependencies")):
        shutil.copytree(os.path.join(REPO, "dependencies"), os.path.join(place, "dependencies"), symlinks=True)
    shutil.copy(os.path.join(REPO, "remappings.txt"), place)
    settings = open(os.path.join(REPO, "foundry.toml")).read()
    settings = settings.replace("[profile.default]\n", "[profile.default]\ncode_size_limit = 200000\ndynamic_test_linking = true\n", 1)
    open(os.path.join(place, "foundry.toml"), "w").write(settings + LIGHT)
    model = os.path.join(place, "test/Model.t.sol")
    text = open(model).read()
    open(model, "w").write(re.sub(r"fuzz\.runs = \d+", "fuzz.runs = 12", text))
    return place


def forge(place, *args):
    env = {**os.environ, "FOUNDRY_FUZZ_RUNS": "24"}
    try:
        r = subprocess.run(["forge", "test", "--isolate", "--fail-fast", *args], cwd=place, env=env, capture_output=True,
                           text=True, timeout=900)
        return r.stdout + r.stderr
    except subprocess.TimeoutExpired:
        return "[FAIL: timeout] timeout("


def judge(place, path):
    """The fast tests first. Only a change that passes them meets the long ones."""
    rounds = [("--match-path", ACCOUNTS)] if "account/" in path else [("--no-match-contract", SLOW), ()]
    for args in rounds:
        out = forge(place, *args)
        if "tests passed, 0 failed" not in out:
            break
    fails = sorted(set(re.findall(r"\[FAIL[^\]]*\] (\w+)\(", out)))
    if fails or "[FAIL" in out:
        return "killed", fails[:3]
    if "tests passed, 0 failed" in out:
        return "survived", []
    return "does not build", []


def results():
    return [json.loads(line) for line in open(OUT)] if os.path.exists(OUT) else []


def run(workers, only):
    os.makedirs(WORK, exist_ok=True)
    done = {(r["f"], r["line"], r["new"], r["kind"]) for r in results()}
    todo, lock = queue.Queue(), threading.Lock()
    for c in changes():
        if (c[0], c[1] + 1, c[3], c[4]) not in done and (not only or any(o in c[0] for o in only)):
            todo.put(c)
    print(todo.qsize(), "changes to try", flush=True)
    places = [copy(k) for k in range(workers)]
    out = forge(places[0])
    if "tests passed, 0 failed" not in out:
        sys.exit("The tests must all pass before anything is changed:\n" + out[-2000:])

    def work(place):
        while True:
            try:
                path, first, last, new, kind = todo.get_nowait()
            except queue.Empty:
                return
            target, source = os.path.join(place, path), open(os.path.join(REPO, path)).read()
            lines = source.split("\n")
            old = "\n".join(lines[first:last + 1])
            lines[first:last + 1] = [new]
            open(target, "w").write("\n".join(lines))
            res, by = judge(place, path)
            open(target, "w").write(source)
            with lock, open(OUT, "a") as f:
                f.write(json.dumps(dict(f=path, line=first + 1, kind=kind, old=old, new=new, res=res, by=by)) + "\n")

    threads = [threading.Thread(target=work, args=(p,)) for p in places]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    score()


def score():
    files = collections.defaultdict(collections.Counter)
    for r in results():
        files[r["f"]][r["res"]] += 1
    for path, c in sorted(files.items()):
        print(f"{path}: {c['killed']} of {c['killed'] + c['survived']} seen")
    for r in results():
        if r["res"] == "survived":
            print(f"\n{r['f']}:{r['line']}\n- {r['old'].strip()}\n+ {r['new'].strip()}")


if __name__ == "__main__":
    what = sys.argv[1] if len(sys.argv) > 1 else "list"
    if what == "run":
        run(int(sys.argv[2]) if len(sys.argv) > 2 else 4, sys.argv[3:])
    elif what == "score":
        score()
    else:
        print(collections.Counter(c[0] for c in changes()))
        print(sum(1 for _ in changes()), "changes")
