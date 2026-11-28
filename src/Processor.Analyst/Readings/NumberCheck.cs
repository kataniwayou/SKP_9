using System.Globalization;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Processor.Analyst.Readings;

/// <summary>
/// The model never produces a number, yet its prose (a conclusion's reasoning, the narrative) is full of
/// them. Code checks each number written against the values of the readings it should come from, and
/// FLAGS the ones it cannot match. It never rejects: a derived figure (a sum, a rate) is legitimate prose
/// that simply cannot be matched, and an operator reading the flag can tell.
/// <para>
/// <b>Matching</b> is tolerant: within 1 % or one unit of the last digit shown, whichever is wider; a
/// byte unit (B, KB, MB, GB, TB, KiB, MiB, GiB, TiB; KB/MB/GB as either 1000 or 1024 powers) is also
/// converted to bytes; a percentage also matches a 0..1 share. A reading's values are every JSON number,
/// every number inside its strings, every array length and its span in seconds, minutes, hours and days.
/// </para>
/// <para>
/// <b>Ignored</b> are numbers inside ids (guids, <c>r12</c> reading ids, tokens like <c>S6</c>,
/// <c>k8s</c> or <c>worker-2</c>) and inside timestamps, dates and clock times. Nothing else is skipped.
/// </para>
/// </summary>
internal static partial class NumberCheck
{
    private const double Relative = 0.01;

    /// <summary>The numbers in <paramref name="text"/> no value of <paramref name="readings"/> supports, as written, once each.</summary>
    internal static IReadOnlyList<string> Unverified(string? text, IEnumerable<Reading> readings)
    {
        ArgumentNullException.ThrowIfNull(readings);
        if (string.IsNullOrWhiteSpace(text))
        {
            return [];
        }

        var claims = Claims(text);
        if (claims.Count == 0)
        {
            return [];
        }

        var values = new List<double>();
        foreach (var r in readings)
        {
            AddValues(r, values);
        }

        values.Sort();
        var sorted = values.ToArray();

        var unverified = new List<string>();
        foreach (var claim in claims)
        {
            if (!Matches(claim, sorted) && !unverified.Contains(claim.Text, StringComparer.Ordinal))
            {
                unverified.Add(claim.Text);
            }
        }

        return unverified;
    }

    internal sealed record Claim(string Text, double Value, double Step, string? Unit);

    /// <summary>The numbers a text states, ids and timestamps masked out first.</summary>
    internal static IReadOnlyList<Claim> Claims(string text)
    {
        var masked = GuidText().Replace(text, Blank);
        masked = Timestamp().Replace(masked, Blank);
        masked = ClockTime().Replace(masked, Blank);

        var claims = new List<Claim>();
        foreach (Match m in Number().Matches(masked))
        {
            var digits = m.Groups["int"].Value.Replace(",", "", StringComparison.Ordinal) + m.Groups["frac"].Value;
            if (!double.TryParse(digits, NumberStyles.Float, CultureInfo.InvariantCulture, out var value))
            {
                continue;
            }

            var decimals = m.Groups["frac"].Success ? m.Groups["frac"].Value.Length - 1 : 0;
            var unit = m.Groups["unit"].Success ? m.Groups["unit"].Value : null;
            claims.Add(new Claim(m.Value.Trim(), value, Math.Pow(10, -decimals), unit));
        }

        return claims;
    }

    private static string Blank(Match m) => new(' ', m.Length);

    private static bool Matches(Claim claim, double[] sorted)
    {
        foreach (var (value, step) in Candidates(claim))
        {
            var tolerance = Math.Max(Relative * Math.Abs(value), step) * (1 + 1e-9);
            if (AnyWithin(sorted, value - tolerance, value + tolerance))
            {
                return true;
            }
        }

        return false;
    }

    private static IEnumerable<(double Value, double Step)> Candidates(Claim c)
    {
        yield return (c.Value, c.Step);
        if (c.Unit is null)
        {
            yield break;
        }

        if (c.Unit == "%")
        {
            yield return (c.Value / 100, c.Step / 100);
            yield break;
        }

        foreach (var factor in Factors(c.Unit))
        {
            yield return (c.Value * factor, c.Step * factor);
        }
    }

    private static double[] Factors(string unit) => unit switch
    {
        "B" => [1],
        "kB" or "KB" => [1e3, 1024],
        "MB" => [1e6, 1024d * 1024],
        "GB" => [1e9, 1024d * 1024 * 1024],
        "TB" => [1e12, 1024d * 1024 * 1024 * 1024],
        "KiB" => [1024],
        "MiB" => [1024d * 1024],
        "GiB" => [1024d * 1024 * 1024],
        "TiB" => [1024d * 1024 * 1024 * 1024],
        _ => [],
    };

    private static bool AnyWithin(double[] sorted, double low, double high)
    {
        var i = Array.BinarySearch(sorted, low);
        if (i < 0)
        {
            i = ~i;
        }

        return i < sorted.Length && sorted[i] <= high;
    }

    private static void AddValues(Reading r, List<double> values)
    {
        var span = r.To - r.From;
        if (span > TimeSpan.Zero)
        {
            values.Add(span.TotalSeconds);
            values.Add(span.TotalMinutes);
            values.Add(span.TotalHours);
            values.Add(span.TotalDays);
        }

        try
        {
            using var doc = JsonDocument.Parse(r.ValueJson);
            Walk(doc.RootElement, values, 0);
        }
        catch (JsonException)
        {
            AddFromText(r.ValueJson, values);
        }
    }

    private static void Walk(JsonElement e, List<double> values, int depth)
    {
        if (depth > 64)
        {
            return;
        }

        switch (e.ValueKind)
        {
            case JsonValueKind.Number:
                if (e.TryGetDouble(out var d))
                {
                    values.Add(Math.Abs(d));
                }

                break;
            case JsonValueKind.String:
                AddFromText(e.GetString() ?? "", values);
                break;
            case JsonValueKind.Array:
                values.Add(e.GetArrayLength());
                foreach (var item in e.EnumerateArray())
                {
                    Walk(item, values, depth + 1);
                }

                break;
            case JsonValueKind.Object:
                foreach (var p in e.EnumerateObject())
                {
                    Walk(p.Value, values, depth + 1);
                }

                break;
        }
    }

    private static void AddFromText(string text, List<double> values)
    {
        foreach (Match m in AnyNumber().Matches(text))
        {
            if (double.TryParse(m.Value, NumberStyles.Float, CultureInfo.InvariantCulture, out var v))
            {
                values.Add(Math.Abs(v));
            }
        }
    }

    [GeneratedRegex("[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}")]
    private static partial Regex GuidText();

    [GeneratedRegex(@"\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?")]
    private static partial Regex Timestamp();

    [GeneratedRegex(@"(?<![\w:])\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?![\w:])")]
    private static partial Regex ClockTime();

    // A number standing on its own: not glued to a letter before it (r12, S6, k8s) nor to "letter-"
    // (worker-2); optionally a byte unit or %, or a duration/multiple suffix; never part of 1.0.0.
    [GeneratedRegex(@"(?<![\w.])(?<![A-Za-z_]-)(?<int>\d{1,3}(?:,\d{3})+|\d+)(?<frac>\.\d+)?(?!\.\d)(?:\s?(?<unit>KiB|MiB|GiB|TiB|kB|KB|MB|GB|TB|B|%)|(?:x|h|m|s|ms|min|d)\b)?(?!\w)")]
    private static partial Regex Number();

    [GeneratedRegex(@"\d+(?:\.\d+)?(?:[eE][+-]?\d+)?")]
    private static partial Regex AnyNumber();
}
