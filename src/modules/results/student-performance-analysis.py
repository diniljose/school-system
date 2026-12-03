import json
import math
import sys
from collections import defaultdict


CHANGE_THRESHOLD = 5.0
LARGE_DROP_THRESHOLD = 15.0
STRONG_SCORE_THRESHOLD = 70.0


def _number(value):
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def _rounded(value):
    return round(value, 1)


def _display(value):
    rounded = _rounded(value)
    return str(int(rounded)) if rounded.is_integer() else str(rounded)


def _subject_percentage(subject):
    obtained = _number(subject.get("obtainedMarks"))
    maximum = _number(subject.get("maxMarks"))
    if obtained is not None and maximum is not None and maximum > 0:
        return _rounded((obtained / maximum) * 100)
    percentage = _number(subject.get("percentage"))
    return _rounded(percentage) if percentage is not None else None


def _subject_passed(subject, percentage, threshold):
    recorded_status = subject.get("isPassed")
    if isinstance(recorded_status, bool):
        return recorded_status
    return percentage >= threshold


def _assessment_status(exams):
    total = len(exams)
    published = sum(1 for exam in exams if exam.get("isPublished") is True)
    unpublished = total - published

    if total == 0:
        state = "no-results"
        message = "There are no recorded exam results to analyse yet."
    elif published == total:
        state = "published"
        message = "These results have been published."
    elif published == 0:
        state = "unpublished"
        message = "These results are not published yet; treat this analysis as provisional."
    else:
        state = "mixed"
        message = "Some results are not published yet; this analysis may change."

    return {
        "state": state,
        "totalResults": total,
        "publishedResults": published,
        "unpublishedResults": unpublished,
        "message": message,
    }


def _subject_story(subject, pass_threshold):
    history = subject["history"]
    count = len(history)
    latest = history[-1]
    previous = history[-2] if count > 1 else None
    recent_change = (
        _rounded(latest["percentage"] - previous["percentage"])
        if previous
        else None
    )
    average = sum(item["percentage"] for item in history) / count
    pass_count = sum(1 for item in history if item["isPassed"])
    pass_rate = (pass_count / count) * 100
    highest = max(item["percentage"] for item in history)
    lowest = min(item["percentage"] for item in history)
    consecutive_below = 0
    for item in reversed(history):
        if item["isPassed"]:
            break
        consecutive_below += 1

    recent_differences = [
        history[index]["percentage"] - history[index - 1]["percentage"]
        for index in range(max(1, count - 2), count)
    ]
    sustained_decline = (
        len(recent_differences) >= 2
        and all(change <= -CHANGE_THRESHOLD for change in recent_differences)
        and highest - latest["percentage"] >= LARGE_DROP_THRESHOLD
    )

    if count < 2:
        trend = "limited-evidence"
        trend_label = "More results needed"
    elif sustained_decline:
        trend = "sustained-decline"
        trend_label = "Several recent results have declined"
    elif recent_change is not None and recent_change <= -CHANGE_THRESHOLD:
        trend = "declining"
        trend_label = "Recent decrease"
    elif recent_change is not None and recent_change >= CHANGE_THRESHOLD:
        trend = "recovering" if not latest["isPassed"] else "improving"
        trend_label = "Recent improvement"
    else:
        trend = "steady"
        trend_label = "No large recent change"

    if count < 2:
        summary = (
            "One result is available. It is too early to tell whether this "
            "score is typical for the student."
        )
    elif recent_change is not None and recent_change > CHANGE_THRESHOLD:
        summary = (
            "Improved by {0} points from {1}% to {2}% since the previous "
            "recorded result.".format(
                _display(recent_change),
                _display(previous["percentage"]),
                _display(latest["percentage"]),
            )
        )
        if not latest["isPassed"]:
            summary += (
                " The latest result is still below the recorded pass "
                "benchmark."
            )
        if highest - latest["percentage"] >= LARGE_DROP_THRESHOLD:
            summary += (
                " An earlier score of {0}% shows a stronger result has "
                "been achieved before.".format(_display(highest))
            )
    elif recent_change is not None and recent_change < -CHANGE_THRESHOLD:
        summary = (
            "Decreased by {0} points from {1}% to {2}% since the previous "
            "recorded result.".format(
                _display(abs(recent_change)),
                _display(previous["percentage"]),
                _display(latest["percentage"]),
            )
        )
        if highest - latest["percentage"] >= LARGE_DROP_THRESHOLD:
            summary += (
                " An earlier score of {0}% shows a stronger result has "
                "been achieved before.".format(_display(highest))
            )
        summary += " A check-in may help identify what support is useful."
    else:
        summary = (
            "The latest recorded result is {0}%, with an average of {1}% "
            "across {2} recorded assessments.".format(
                _display(latest["percentage"]),
                _display(average),
                count,
            )
        )

    if consecutive_below >= 2:
        summary += (
            " The last {0} recorded results were below the pass benchmark."
            .format(consecutive_below)
        )

    consistent_strength = (
        count >= 3
        and average >= pass_threshold + 10
        and pass_rate >= 66.7
        and latest["isPassed"]
    )
    strong_result_demonstrated = (
        count >= 2 and highest >= max(STRONG_SCORE_THRESHOLD, pass_threshold + 20)
    )
    if consistent_strength:
        strength_label = "Consistent strength across several assessments"
    elif strong_result_demonstrated:
        strength_label = "Strong result demonstrated earlier"
    elif count >= 2 and not latest["isPassed"] and pass_count > 0:
        strength_label = "Passed an earlier assessment"
    else:
        strength_label = None

    needs_attention = (
        not latest["isPassed"]
        or (
            recent_change is not None
            and recent_change <= -LARGE_DROP_THRESHOLD
        )
    )
    if count >= 4:
        evidence = "several assessments"
    elif count >= 2:
        evidence = "early pattern"
    else:
        evidence = "single result"

    return {
        "subjectId": subject["subjectId"],
        "subjectName": subject["subjectName"],
        "subjectCode": subject["subjectCode"],
        "examCount": count,
        "averagePercentage": _rounded(average),
        "highestPercentage": _rounded(highest),
        "lowestPercentage": _rounded(lowest),
        "passCount": pass_count,
        "passRate": _rounded(pass_rate),
        "latest": latest,
        "previous": previous,
        "recentChange": recent_change,
        "consecutiveBelowPass": consecutive_below,
        "trend": trend,
        "trendLabel": trend_label,
        "strengthLabel": strength_label,
        "needsAttention": needs_attention,
        "evidence": evidence,
        "summary": summary,
        "history": history,
    }


def analyze(payload):
    exams = payload.get("examResults") or []
    pass_threshold = _number(payload.get("passThreshold")) or 40.0
    exams = sorted(
        exams,
        key=lambda exam: (
            str(exam.get("examDate") or ""),
            str(exam.get("examId") or ""),
        ),
    )

    grouped = defaultdict(list)
    subject_details = {}
    for exam in exams:
        for subject in exam.get("subjects") or []:
            percentage = _subject_percentage(subject)
            if percentage is None:
                continue
            subject_id = str(subject.get("subjectId") or "")
            subject_name = str(subject.get("subjectName") or "Unknown subject")
            key = subject_id or subject_name
            subject_details[key] = {
                "subjectId": subject_id or key,
                "subjectName": subject_name,
                "subjectCode": str(subject.get("subjectCode") or ""),
            }
            grouped[key].append({
                "examId": str(exam.get("examId") or ""),
                "examName": str(exam.get("examName") or "Exam"),
                "examType": str(exam.get("examType") or ""),
                "examDate": exam.get("examDate"),
                "percentage": percentage,
                "obtainedMarks": _number(subject.get("obtainedMarks")),
                "maxMarks": _number(subject.get("maxMarks")),
                "grade": str(subject.get("grade") or ""),
                "isPassed": _subject_passed(
                    subject,
                    percentage,
                    pass_threshold,
                ),
                "isPublished": exam.get("isPublished") is True,
            })

    stories = []
    for key, history in grouped.items():
        story = _subject_story(
            dict(subject_details[key], history=history),
            pass_threshold,
        )
        stories.append(story)

    stories.sort(
        key=lambda item: (
            not item["needsAttention"],
            -item["examCount"],
            item["averagePercentage"],
        )
    )

    strengths = [
        story for story in stories
        if story["strengthLabel"] is not None
    ]
    strengths.sort(
        key=lambda item: (
            item["strengthLabel"] != "Consistent strength across several assessments",
            -item["highestPercentage"],
            -item["averagePercentage"],
        )
    )
    needs_attention = [
        story for story in stories if story["needsAttention"]
    ]

    recent_changes = []
    for story in stories:
        if story["recentChange"] is None:
            continue
        change = story["recentChange"]
        if abs(change) < CHANGE_THRESHOLD:
            direction = "little-change"
            wording = "changed only slightly"
        elif change > 0:
            direction = "improved"
            wording = "improved by {0} points".format(_display(change))
        else:
            direction = "declined"
            wording = "fell by {0} points".format(_display(abs(change)))

        recent_changes.append({
            "subjectId": story["subjectId"],
            "subjectName": story["subjectName"],
            "previousExamName": story["previous"]["examName"],
            "examName": story["latest"]["examName"],
            "previousPercentage": story["previous"]["percentage"],
            "percentage": story["latest"]["percentage"],
            "difference": _rounded(change),
            "direction": direction,
            "summary": (
                "{0} {1}% to {2}% from {3} to {4}.".format(
                    story["subjectName"],
                    _display(story["previous"]["percentage"]),
                    _display(story["latest"]["percentage"]),
                    story["previous"]["examName"],
                    story["latest"]["examName"],
                )
            ) if direction == "little-change" else (
                "{0} {1} from {2}% to {3}% between {4} and {5}.".format(
                    story["subjectName"],
                    wording,
                    _display(story["previous"]["percentage"]),
                    _display(story["latest"]["percentage"]),
                    story["previous"]["examName"],
                    story["latest"]["examName"],
                )
            ),
        })

    recent_changes.sort(key=lambda item: abs(item["difference"]), reverse=True)

    if strengths:
        lead = strengths[0]
        headline = "{0} has the strongest demonstrated result.".format(
            lead["subjectName"]
        )
    elif stories:
        headline = "Subject patterns are emerging; more results will make them clearer."
    else:
        headline = "There are no subject results to compare yet."

    overview_parts = []
    if strengths:
        lead = strengths[0]
        overview_parts.append(
            "{0} reached {1}% on an earlier assessment.".format(
                lead["subjectName"],
                _display(lead["highestPercentage"]),
            )
        )
        if lead["latest"]["isPassed"] is False:
            overview_parts.append(
                "Its latest result is {0}%, so the earlier strength is not "
                "showing in the most recent assessment.".format(
                    _display(lead["latest"]["percentage"])
                )
            )
    if needs_attention:
        next_attention = next(
            (
                item for item in needs_attention
                if not strengths or item["subjectId"] != strengths[0]["subjectId"]
            ),
            None,
        )
        if next_attention:
            overview_parts.append(next_attention["summary"])
        elif not overview_parts:
            overview_parts.append(needs_attention[0]["summary"])
    if not overview_parts and stories:
        overview_parts.append(
            "No subject currently meets the stronger-evidence criteria; "
            "review the subject histories below."
        )

    if not stories:
        overview = "No subject scores are available for comparison yet."
    else:
        overview = " ".join(overview_parts)

    support_actions = []
    for story in needs_attention[:3]:
        if story["recentChange"] is not None and story["recentChange"] < -CHANGE_THRESHOLD:
            action = (
                "Ask what changed in recent {0} topics or assessments, review "
                "one recent piece of classwork together, and agree on one "
                "manageable next step. Marks alone cannot explain the cause."
            ).format(story["subjectName"])
        elif not story["latest"]["isPassed"]:
            action = (
                "Review the most recent {0} topics with the student and teacher, "
                "then agree on one focused practice goal."
            ).format(story["subjectName"])
        else:
            action = (
                "Continue the approaches that are working in {0} and check "
                "progress at the next assessment."
            ).format(story["subjectName"])
        support_actions.append({
            "subjectId": story["subjectId"],
            "subjectName": story["subjectName"],
            "action": action,
        })

    evidence_note = (
        "Comparisons use each subject's recorded assessments; a subject missing "
        "from an exam is not counted as zero. Exam formats and difficulty can "
        "differ. A score pattern is a prompt for conversation, not proof of "
        "ability, effort, focus, or cause."
    )
    if len(exams) < 3:
        evidence_note += " Fewer than three exams are available, so patterns are early."

    return {
        "headline": headline,
        "overview": overview,
        "passThreshold": pass_threshold,
        "assessmentStatus": _assessment_status(exams),
        "strengths": strengths[:3],
        "needsAttention": needs_attention[:3],
        "recentChanges": recent_changes,
        "subjectStories": stories,
        "supportActions": support_actions,
        "evidenceNote": evidence_note,
    }


def main():
    payload = json.loads(sys.stdin.buffer.read().decode("utf-8"))
    output = json.dumps(analyze(payload), ensure_ascii=True, allow_nan=False)
    sys.stdout.write(output + "\n")


if __name__ == "__main__":
    main()
