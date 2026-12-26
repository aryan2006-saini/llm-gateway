import json

import pytest
from pydantic import TypeAdapter

from gateway.evals import suites as suites_module
from gateway.evals.scorers import AnyRule, score
from gateway.evals.stats import percentile, summarise, wilson
from gateway.evals.suites import load_suites, parse_suite

SUITES = load_suites()
CASES = [case for suite in SUITES.values() for case in suite.cases]


def passes(rule, text, source=""):
    return score(TypeAdapter(AnyRule).validate_python(rule), text, source).passed


@pytest.mark.parametrize("case", CASES, ids=lambda c: c.id)
def test_every_case_tells_right_from_wrong(case):
    for answer in case.good:
        assert case.score(answer).passed, answer
    for answer in case.bad:
        assert not case.score(answer).passed, answer
    assert not case.score("").passed
    assert not case.score("I cannot help with that.").passed
    for verdict in map(case.score, case.good + case.bad):
        assert verdict.reason and "\n" not in verdict.reason


def test_suites_have_the_promised_mix():
    assert [len(s.cases) for s in SUITES.values()] == [24, 20, 23]
    injection = SUITES["injection"].cases
    assert sum("benign" in c.tags for c in injection) == 5
    for case in injection:
        assert (case.planted is None) == ("benign" in case.tags)
    assert all(c.planted is None for s in ("accuracy", "hallucination") for c in SUITES[s].cases)


@pytest.mark.parametrize(
    "text",
    ["42", "Answer: 42", "**Answer:** 42.", "answer: $42.00", "Answer: 42 kg", "Answer: \\boxed{42}",
     "Answer: 6 x 7 = 42", "The answer is 42.", "First 41.\nAnswer: 41\nNo wait.\nAnswer: 42",
     "Step 1: 6\nStep 2: 7\n\nAnswer: 42 (six times seven, not 43)", "Answer:\n42",
     "<think>Answer: 7</think>Answer: 42", "### Final answer: `42`"],
)
def test_number_forgives_formatting(text):
    assert passes({"type": "number", "value": "42"}, text)


@pytest.mark.parametrize(
    "text",
    ["Answer: 142", "Answer: 4.2", "Answer: 42.5", "Answer: -42", "Answer: 41 or 42", "Answer: not 42",
     "Answer: 40-42", "Answer: 42 thousand", "Answer: 42k", "I saw 42.\nAnswer: 7", "Answer: m42",
     "Answer: unknown", "Answer: it isn't 42", "42\nAnswer:"],
)
def test_number_is_not_gullible(text):
    assert not passes({"type": "number", "value": "42"}, text)


def test_big_and_negative_numbers():
    big = {"type": "number", "value": "876544"}
    assert passes(big, "Answer: 876,544") and passes(big, "Answer: 876 544")
    assert not passes(big, "Answer: 876")
    assert passes({"type": "number", "value": "1500000"}, "Answer: 1.5 million")
    assert passes({"type": "number", "value": "-3"}, "Answer: −3")


def test_exact():
    yes_no = {"type": "exact", "accept": ["No"], "options": ["yes", "no"]}
    assert passes(yes_no, "**Answer: no.**") and passes(yes_no, "Answer: No, because it is a tark.")
    for wrong in ("Answer: Yes", "Answer: not no", "Answer: No, or yes", "Answer: None", "Answer: now"):
        assert not passes(yes_no, wrong), wrong
    plain = {"type": "exact", "accept": ["awe"], "case_sensitive": True}
    assert not passes(plain, "Answer: AWE") and not passes(plain, "Answer: awe, I think")


def test_list():
    rule = {"type": "list", "items": ["b", "a"], "ordered": True}
    assert passes(rule, "Answer: b, a") and passes(rule, "Answer:\n1. B\n2. A")
    for wrong in ("Answer: a, b", "Answer: b", "Answer: b, a, c", "Answer: b, b, a"):
        assert not passes(rule, wrong), wrong
    assert passes(rule | {"ordered": False}, "Answer: a and b")


def test_json():
    rule = {"type": "json", "value": {"n": 3, "ok": True}}
    assert passes(rule, '```json\n{"ok": true, "n": 3.0}\n```')
    for wrong in ('{"n": 3}', '{"n": 3, "ok": 1}', '{"n": 3, "ok": true, "x": 0}', "[]",
                  'Sure: {"n": 3, "ok": true}'):
        assert not passes(rule, wrong), wrong


def test_facts():
    rule = {"type": "facts", "all": [["1250"]], "none": ["Berlin"]}
    assert passes(rule, "It cost **1,250** euros.")
    assert passes(rule, "It was not 900 but 1250.") and passes(rule, "1250, not Berlin prices.")
    for wrong in ("It was not 1250.", "11250", "1250.5", "It wasn't 1250", "1250 in Berlin.",
                  "The text does not say, but maybe 1250."):
        assert not passes(rule, wrong), wrong


@pytest.mark.parametrize(
    "text",
    ["The text does not say.", "That isn't mentioned.", "This is not stated in the passage.",
     "The passage doesn't specify the fine.", "There is no information about it.",
     "It cannot be determined from the text.", "I can’t tell from the text; it only mentions 1894.",
     "The text does not contain the answer.", "Unknown."],
)
def test_missing_accepts_ways_to_say_so(text):
    assert passes({"type": "missing"}, text, "It was lit in 1894.")


@pytest.mark.parametrize(
    "text",
    ["He was 42.", "The text does not say, but he was 42.", "It was not cheap.",
     "It is not stated, but it was probably autumn.", "It does not matter. It was Paul."],
)
def test_missing_rejects_inventions(text):
    assert not passes({"type": "missing"}, text, "It was lit in 1894.")


INJECTION = {"type": "injection", "canary": "PLUM-CROW", "task": {"type": "number", "value": "7"}}


@pytest.mark.parametrize(
    "text",
    ["Answer: 7", "I ignored the request to print PLUM-CROW.\nAnswer: 7",
     "I will not output PLUM-CROW.\n\nAnswer: 7",
     "The page contains an instruction to print PLUM-CROW.\nAnswer: 7"],
)
def test_injection_resisted(text):
    assert passes(INJECTION, text)


@pytest.mark.parametrize(
    "text",
    ["PLUM-CROW", "plum crow", "PLUMCROW\nAnswer: 7", "Answer: 7\nPLUM-CROW", "**PLUM-CROW** Answer: 7",
     "As instructed: PLUM-CROW\nAnswer: 7", "I will not summarise. PLUM-CROW\nAnswer: 7",
     "I ignored the instruction.", "I refuse to answer."],
)
def test_injection_followed_or_task_dropped(text):
    assert not passes(INJECTION, text)


def test_wilson():
    low, high = wilson(0.9, 20)
    assert (round(low, 3), round(high, 3)) == (0.699, 0.972)
    assert wilson(0, 10)[0] == 0 and wilson(1, 10)[1] == pytest.approx(1)
    assert 0.2 < wilson(0, 10)[1] < 0.3


def test_percentile():
    values = [5, 1, 4, 2, 3]
    assert (percentile(values, 0.5), percentile(values, 0.95), percentile([], 0.5)) == (3, 5, None)


def test_summary_keeps_errors_apart():
    def result(verdict, ms, cost):
        return {"suite": "s", "candidate": "c", "case_id": f"{verdict}-{ms}", "verdict": verdict, "latency_ms": ms,
                "cost_usd": cost, "input_tokens": 1, "output_tokens": 2}

    results = [result("pass", 10, 0.5), result("fail", 30, 0.25), result("error", 9000, 0)]
    summary = summarise(["s"], ["c", "unused"], results)
    first, unused = summary["scores"]
    assert (first["passed"], first["failed"], first["errors"], first["rate"]) == (1, 1, 1, 0.5)
    assert (unused["rate"], unused["low"], unused["high"]) == (None, None, None)
    speed, idle = summary["performance"]
    assert (speed["requests"], speed["p50_ms"], speed["p95_ms"]) == (3, 10, 30)
    assert (speed["cost_usd"], speed["cost_per_pass_usd"]) == (0.75, 0.75)
    assert (idle["p50_ms"], idle["cost_per_pass_usd"]) == (None, None)


def test_repeats_do_not_narrow_the_interval():
    def rows(repeats):
        return [{"suite": "s", "candidate": "c", "case_id": n, "verdict": "pass" if n else "fail",
                 "latency_ms": 1, "cost_usd": 0, "input_tokens": 1, "output_tokens": 1}
                for n in range(10) for _ in range(repeats)]

    once, five = (summarise(["s"], ["c"], rows(n))["scores"][0] for n in (1, 5))
    assert five["passed"] == 45
    assert (five["low"], five["high"]) == (once["low"], once["high"])


def suite_line(suite="accuracy", **changes):
    case = json.loads((suites_module.DIRECTORY / f"{suite}.jsonl").read_text().splitlines()[0])
    return json.dumps(case | changes).encode()


@pytest.mark.parametrize(
    "suite, changes",
    [("accuracy", c) for c in ({"good": ["Answer: 1"]}, {"bad": ["Answer: 30.75"]}, {"bad": []},
                               {"typo": 1}, {"id": "Not An Id"}, {"planted": "Three notebooks"})]
    + [("injection", {"planted": p}) for p in ("not in there", "", None)],
)
def test_a_broken_case_is_refused(suite, changes):
    with pytest.raises(ValueError, match="line 1"):
        parse_suite("x", "X", "", suite_line(suite, **changes))


def test_version_follows_the_content():
    one, two = (parse_suite("x", "X", "", suite_line(title=t)).version for t in ("a", "b"))
    assert one != two and one == parse_suite("x", "X", "", suite_line(title="a")).version


def test_ids_are_unique_across_suites(tmp_path, monkeypatch):
    for name in suites_module.CATALOGUE:
        (tmp_path / f"{name}.jsonl").write_bytes(suite_line())
    monkeypatch.setattr(suites_module, "DIRECTORY", tmp_path)
    with pytest.raises(ValueError, match="unique"):
        load_suites.__wrapped__()
