"""固定数学操作。只接受 JSON AST，绝不对输入做可执行字符串解析。"""
import sys
import json
import re

VERSION = "1.0.0"
MAX_INPUT = 262144


def apply_limits():
    if sys.platform != "linux":
        raise RuntimeError("Strict worker requires verified Linux resource limits")
    import resource
    limits = json.loads(sys.argv[1]) if len(sys.argv) > 1 else {"cpuSeconds": 6, "memoryMiB": 512, "fileBytes": 1048576, "descriptors": 32}
    for name in ["cpuSeconds", "memoryMiB", "fileBytes", "descriptors"]:
        if type(limits.get(name)) is not int or limits[name] < 1:
            raise ValueError("Mandatory resource limit is invalid")
    for which, value in [(resource.RLIMIT_CPU, limits["cpuSeconds"]), (resource.RLIMIT_AS, limits["memoryMiB"] * 1024 * 1024), (resource.RLIMIT_FSIZE, limits["fileBytes"]), (resource.RLIMIT_NOFILE, limits["descriptors"])]:
        resource.setrlimit(which, (value, value))
        if resource.getrlimit(which) != (value, value):
            raise RuntimeError("Resource limit could not be enforced")


def fields(value, required, optional=()):
    if not isinstance(value, dict) or not set(required).issubset(value) or set(value) - set(required) - set(optional):
        raise ValueError("Invalid or unknown AST/request fields")


class Mathematics:
    def __init__(self, s):
        self.s = s
        self.nodes = 0
        self.symbols = {}
        self.denominators = []

    def integer(self, value):
        if not isinstance(value, str) or not re.fullmatch(r"-?(0|[1-9][0-9]*)", value) or len(value) > 1024:
            raise ValueError("Invalid or oversized exact integer")
        return int(value)

    def build(self, node, depth=0):
        self.nodes += 1
        if self.nodes > 1024 or depth > 32:
            raise ValueError("Expression complexity limit")
        if not isinstance(node, dict):
            raise ValueError("Expression must be a JSON AST, not executable text")
        kind = node.get("kind")
        s = self.s
        if kind == "integer":
            fields(node, ["kind", "value"])
            return s.Integer(self.integer(node["value"]))
        if kind == "rational":
            fields(node, ["kind", "numerator", "denominator"])
            denominator = self.integer(node["denominator"])
            if denominator == 0:
                raise ValueError("Zero denominator")
            return s.Rational(self.integer(node["numerator"]), denominator)
        if kind == "constant":
            fields(node, ["kind", "name"])
            if node["name"] != "i":
                raise ValueError("Unsupported constant")
            return s.I
        if kind == "symbol":
            fields(node, ["kind", "name"])
            name = node["name"]
            if not isinstance(name, str) or not re.fullmatch(r"[A-Za-z][A-Za-z0-9_]{0,31}", name):
                raise ValueError("Invalid symbol name")
            if name not in self.symbols:
                if len(self.symbols) >= 8:
                    raise ValueError("Symbol count limit")
                self.symbols[name] = s.Symbol(name)
            return self.symbols[name]
        if kind == "operation":
            fields(node, ["kind", "op", "args"])
            args = node["args"]
            if not isinstance(args, list) or not 1 <= len(args) <= 32:
                raise ValueError("Operation arity limit")
            values = [self.build(a, depth + 1) for a in args]
            op = node["op"]
            if op == "add" and len(values) >= 2:
                return s.Add(*values, evaluate=False)
            if op == "multiply" and len(values) >= 2:
                return s.Mul(*values, evaluate=False)
            if op == "negate" and len(values) == 1:
                return s.Mul(-1, values[0], evaluate=False)
            if op == "divide" and len(values) == 2:
                self.denominators.append(values[1])
                return s.Mul(values[0], s.Pow(values[1], -1, evaluate=False), evaluate=False)
            if op == "power" and len(values) == 2 and values[1].is_Rational and abs(values[1]) <= 64:
                if values[1] < 0:
                    self.denominators.append(values[0])
                return s.Pow(*values, evaluate=False)
            raise ValueError("Unsupported operation or exponent/arity limit")
        raise ValueError("Unsupported AST kind")

    def encode(self, value):
        s = self.s
        if value.is_Integer:
            return {"kind": "integer", "value": str(value)}
        if value.is_Rational:
            return {"kind": "rational", "numerator": str(value.p), "denominator": str(value.q)}
        if value == s.I:
            return {"kind": "constant", "name": "i"}
        for cls, op in [(s.Add, "add"), (s.Mul, "multiply"), (s.Pow, "power")]:
            if isinstance(value, cls):
                return {"kind": "operation", "op": op, "args": [self.encode(a) for a in value.args]}
        raise ValueError("Exact result is outside the supported certificate AST")


def main():
    import sympy as s
    if s.__version__ != "1.14.0":
        raise ValueError("Incompatible SymPy version; install requirements.lock")
    raw = sys.stdin.buffer.read(MAX_INPUT + 1)
    if len(raw) > MAX_INPUT:
        raise ValueError("Input byte limit exceeded")
    request = json.loads(raw)
    if request.get("schemaVersion") != 1:
        raise ValueError("Unsupported worker schemaVersion")
    if request.get("operation") == "handshake":
        fields(request, ["schemaVersion", "operation"])
        import resource
        return {"workerVersion": VERSION, "sympyVersion": s.__version__, "pythonVersion": sys.version.split()[0], "protocolVersion": 1, "enforcedLimits": {"cpu": list(resource.getrlimit(resource.RLIMIT_CPU)), "memory": list(resource.getrlimit(resource.RLIMIT_AS)), "file": list(resource.getrlimit(resource.RLIMIT_FSIZE)), "descriptors": list(resource.getrlimit(resource.RLIMIT_NOFILE))}}
    if request.get("operation") == "evaluate":
        fields(request, ["schemaVersion", "operation", "expression"])
        math = Mathematics(s)
        expression = math.build(request["expression"])
        if expression.free_symbols or any(s.simplify(d) == 0 for d in math.denominators):
            raise ValueError("Evaluation requires a defined constant expression")
        value = s.simplify(expression)
        return {"value": math.encode(value), "display": str(value), "exact": True}
    if request.get("operation") in ("solve", "verify_solution"):
        fields(request, ["schemaVersion", "operation", "expression", "variable", "domain"], ["rhs", "values", "parameters"])
        math = Mathematics(s)
        parameters = request.get("parameters", {})
        if not isinstance(parameters, dict) or len(parameters) > 4 or any(not re.fullmatch(r"[A-Za-z][A-Za-z0-9_]{0,31}", n) or v not in ("zero", "nonzero") or n == request["variable"] for n, v in parameters.items()):
            raise ValueError("Invalid parameter cases")
        for name, case in parameters.items():
            math.symbols[name] = s.Integer(0) if case == "zero" else s.Symbol(name, zero=False)
        lhs = math.build(request["expression"])
        rhs = math.build(request.get("rhs", {"kind": "integer", "value": "0"}))
        variable = math.build({"kind": "symbol", "name": request["variable"]})
        expression = lhs - rhs
        nonzero_parameters = [math.symbols[n] for n, case in parameters.items() if case == "nonzero"]
        if expression.free_symbols - {variable, *nonzero_parameters}:
            raise ValueError("Unsupported symbolic parameters: split explicit parameter cases first")
        domain = {"real": s.S.Reals, "complex": s.S.Complexes, "integer": s.S.Integers, "rational": s.S.Rationals}.get(request["domain"])
        if domain is None:
            raise ValueError("Equation needs an explicit supported domain")
        for denominator in math.denominators:
            if s.simplify(denominator) == 0:
                raise ValueError("Original expression is nowhere defined")
        numerator, denominator = s.fraction(s.together(expression))
        coefficient_domain = s.QQ.frac_field(*nonzero_parameters) if nonzero_parameters else s.QQ
        polynomial = s.Poly(numerator, variable, domain=coefficient_domain)
        if nonzero_parameters and not polynomial.is_zero:
            if polynomial.degree() > 1:
                raise ValueError("Parameter certificates currently support only linear constant-root families")
            leading = s.Poly(polynomial.LC(), *nonzero_parameters, domain=s.QQ)
            if len(leading.terms()) != 1:
                raise ValueError("Leading coefficient needs further explicit degeneracy cases")
        if polynomial.degree() > 16:
            raise ValueError("Polynomial degree limit")
        exclusions = set()
        for d in [*math.denominators, denominator]:
            n = s.fraction(s.together(d))[0]
            p = s.Poly(n, variable, domain=coefficient_domain)
            if nonzero_parameters and p.degree() > 0:
                raise ValueError("Parameter-dependent exclusion roots are unsupported")
            if p.degree() > 16:
                raise ValueError("Denominator degree limit")
            if p.degree() == 0 and nonzero_parameters:
                nonzero = s.Poly(p.as_expr(), *nonzero_parameters, domain=s.QQ)
                if len(nonzero.terms()) != 1:
                    raise ValueError("Parameter denominator needs additional degeneracy cases")
                zeroes = s.S.EmptySet
            else:
                zeroes = s.solveset(p.as_expr(), variable, domain=domain)
            if not isinstance(zeroes, s.FiniteSet) and zeroes != s.S.EmptySet:
                raise ValueError("Unsupported infinite exclusion set")
            exclusions.update(zeroes)

        def valid(value):
            return domain.contains(value) == s.true and value not in exclusions and all(s.simplify(d.subs(variable, value)) != 0 for d in math.denominators) and s.simplify(expression.subs(variable, value)) == 0

        if request["operation"] == "verify_solution":
            values = request.get("values", [])
            if not isinstance(values, list) or len(values) > 32:
                raise ValueError("Candidate value count limit")
            checked = [s.simplify(math.build(v)) for v in values]
            if any(v.free_symbols for v in checked):
                raise ValueError("Witness must be a constant")
            return {"valid": [bool(valid(v)) for v in checked], "normalizedValues": [str(s.simplify(v)) for v in checked], "complete": False, "excluded": [str(v) for v in sorted(exclusions, key=s.default_sort_key)]}
        if polynomial.is_zero:
            return {"values": [], "displayValues": [], "solutionKind": "all_except", "complete": True, "domain": request["domain"], "excluded": [str(v) for v in sorted(exclusions, key=s.default_sort_key)], "certificate": "rational-roots-v1"}
        if nonzero_parameters:
            root = s.simplify(-polynomial.TC() / polynomial.LC()) if polynomial.degree() == 1 else None
            if root is not None and root.free_symbols:
                raise ValueError("Parameter-dependent root AST is not supported by this certificate")
            solutions = s.FiniteSet(root) if root is not None and domain.contains(root) == s.true else s.S.EmptySet
        else:
            solutions = s.solveset(polynomial.as_expr(), variable, domain=domain)
        if not isinstance(solutions, s.FiniteSet) and solutions != s.S.EmptySet:
            raise ValueError("Unsupported nonfinite solution certificate")
        values = [v for v in sorted(solutions, key=s.default_sort_key) if valid(v)]
        return {"values": [math.encode(v) for v in values], "displayValues": [str(v) for v in values], "solutionKind": "finite", "complete": True, "domain": request["domain"], "excluded": [str(v) for v in sorted(exclusions, key=s.default_sort_key)], "certificate": "rational-roots-v1"}
    if request.get("operation") == "identity":
        fields(request, ["schemaVersion", "operation", "expression", "rhs"])
        math = Mathematics(s)
        lhs, rhs = math.build(request["expression"]), math.build(request["rhs"])
        numerator = s.fraction(s.together(lhs - rhs))[0]
        if numerator.free_symbols:
            polynomial = s.Poly(numerator, *sorted(numerator.free_symbols, key=str), domain=s.QQ)
            if polynomial.total_degree() > 32:
                raise ValueError("Identity degree limit")
        equal = s.expand(numerator) == 0
        return {"equal": bool(equal), "complete": not math.denominators, "domain": "algebraic-defined-domain", "exclusions": [str(d) + " != 0" for d in math.denominators], "certificate": "algebraic-identity-v1"}
    if request.get("operation") == "finite_check":
        fields(request, ["schemaVersion", "operation", "variable", "predicate"], ["values", "range", "premises", "domain"])
        math = Mathematics(s)
        variable = math.build({"kind": "symbol", "name": request["variable"]})

        def predicate(node, value):
            kind = node.get("kind") if isinstance(node, dict) else None
            if kind == "prime":
                fields(node, ["kind", "expression"])
                term = s.simplify(math.build(node["expression"]).subs(variable, value))
                if not term.is_Integer:
                    raise ValueError("Primality requires an integer")
                return bool(s.isprime(term))
            if kind in ("equal", "not_equal", "less_than", "less_equal"):
                fields(node, ["kind", "left", "right"])
                left = s.simplify(math.build(node["left"]).subs(variable, value))
                right = s.simplify(math.build(node["right"]).subs(variable, value))
                if left.free_symbols or right.free_symbols or left.has(s.zoo, s.nan) or right.has(s.zoo, s.nan):
                    raise ValueError("Undefined or symbolic finite predicate")
                result = {"equal": lambda: s.Eq(left, right), "not_equal": lambda: s.Ne(left, right), "less_than": lambda: left < right, "less_equal": lambda: left <= right}[kind]()
                if result not in (s.true, s.false):
                    raise ValueError("Undecidable finite predicate")
                return bool(result)
            raise ValueError("Unsupported predicate")

        if ("values" in request) == ("range" in request):
            raise ValueError("Provide exactly one finite values list or integer range")
        if "range" in request:
            bounds = request["range"]
            fields(bounds, ["start", "end"])
            start, end = bounds["start"], bounds["end"]
            if type(start) is not int or type(end) is not int or end < start or end - start >= 1000 or max(abs(start), abs(end)) > 1000000:
                raise ValueError("Finite range limit")
            values = list(map(s.Integer, range(start, end + 1)))
        else:
            if not isinstance(request["values"], list) or len(request["values"]) > 1000:
                raise ValueError("Finite value count limit")
            values = [s.simplify(math.build(v)) for v in request["values"]]
            if any(v.free_symbols for v in values):
                raise ValueError("Finite domain must be explicit constants")
        premises = request.get("premises", [])
        domain = {"integer": s.S.Integers, "rational": s.S.Rationals, "real": s.S.Reals, "complex": s.S.Complexes}.get(request.get("domain", "complex"))
        if domain is None:
            raise ValueError("Explicit finite-check domain is unsupported")
        if not isinstance(premises, list) or len(premises) > 16:
            raise ValueError("Premise count limit")
        witnesses, counterexamples, skipped = [], [], []
        for value in values:
            # 逐项重置 AST 复杂度计数，避免把有限域长度误计为单个表达式深度。
            math.nodes = 0
            math.denominators = []
            if domain.contains(value) != s.true or not all(predicate(p, value) for p in premises):
                skipped.append(math.encode(value))
            else:
                holds = predicate(request["predicate"], value)
                if any(s.simplify(d.subs(variable, value)) == 0 for d in math.denominators):
                    raise ValueError("Original finite predicate has a singularity")
                (witnesses if holds else counterexamples).append(math.encode(value))
        return {"witnesses": witnesses, "counterexamples": counterexamples, "skipped": skipped, "checked": len(witnesses) + len(counterexamples), "complete": True, "scope": "explicit_finite_domain", "certificate": "finite-enumeration-v1"}
    raise ValueError("Unavailable mathematical operation")


if __name__ == "__main__":
    try:
        apply_limits()
        result = main()
        print(json.dumps({"ok": True, "schemaVersion": 1, "result": result}, ensure_ascii=False, separators=(",", ":")))
    except Exception as exc:
        print(json.dumps({"ok": False, "schemaVersion": 1, "error": {"type": type(exc).__name__, "message": str(exc)[:2048]}}, ensure_ascii=False))
        sys.exit(1)
