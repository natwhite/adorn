/**
 * Structured diagnostic codes (DEC-131). Every development diagnostic reaches the sink with a stable `ADN` code
 * as data (the second argument), beside the unchanged free-text message. The codes are the ones the build-time
 * lint (`adorn/eslint`) reports for the same problem, so a host or a CI gate can count by code instead of
 * matching message text.
 */

/* eslint-disable adorn/typed-parameters, adorn/optional-matches-ts, adorn/contract-spec-shape, adorn/installer-present -- this file triggers each development diagnostic on purpose */
import {
    ArrayOf,
    Contract,
    contract,
    flushContractDiagnostics,
    GreaterThanEqual,
    NumberContracts as N,
    Observe,
    OneOf,
    Sensitive,
    setContractDiagnosticsEnabled,
    setContractDiagnosticsSink,
    setObservationSink,
    StringContracts as S,
    Telemetry,
    ArrayContracts,
    EnumContracts,
} from '../index';
import {toolSchemaFrom} from '../schema';
import type {AdornDiagnostic} from '../index';

function capture(build: () => void): AdornDiagnostic[] {
    const seen: AdornDiagnostic[] = [];
    setContractDiagnosticsEnabled(true);
    setContractDiagnosticsSink((message, diagnostic) => {
        expect(diagnostic.message).toBe(message);
        seen.push(diagnostic);
    });
    try {
        build();
        flushContractDiagnostics();
    } finally {
        setContractDiagnosticsSink(null);
    }
    return seen;
}
const codes = (seen: AdornDiagnostic[]): string[] => seen.map(d => d.code);

describe('every development diagnostic carries its ADN code (DEC-131)', () => {
    it('ADN0001: an untyped defaulted parameter past the signature', () => {
        const seen = capture(() => {
            @Contract()
            class Detector {
                detect(@GreaterThanEqual(0) page: number, timeoutMs = 30_000) {
                    return [page, timeoutMs];
                }
            }
            void Detector;
        });
        expect(codes(seen)).toEqual(['ADN0001']);
        expect(seen[0].message).toMatch(/parameter 'timeoutMs' has no type/);
    });

    it('ADN0002: an unsatisfiable stack, on the installer and on toolSchemaFrom', () => {
        const installed = capture(() => {
            @Contract()
            class Bad {
                pick(@ArrayOf(S.NotEmpty()) @OneOf(['a', 'b']) subjects: string[]) {
                    return subjects;
                }
            }
            void Bad;
        });
        expect(codes(installed)).toEqual(['ADN0002']);
        const projected = capture(() => {
            toolSchemaFrom({
                name: 'pick',
                params: {
                    subjects: {
                        descriptor: [ArrayContracts.ArrayOf(S.NotEmpty()), EnumContracts.OneOf(['a', 'b'])],
                    },
                },
            });
        });
        expect(codes(projected)).toEqual(['ADN0002']);
    });

    it('ADN0502: a contract() required slot a default can never reach', () => {
        const seen = capture(() => {
            contract({params: [S.Str(), N.Finite()]}, (a: string, b = 1) => [a, b]);
        });
        expect(codes(seen)).toEqual(['ADN0502']);
    });

    it('ADN0503: parameter constraints on a class nothing installs', () => {
        const seen = capture(() => {
            class Forgotten {
                run(@GreaterThanEqual(0) n: number) {
                    return n;
                }
            }
            void Forgotten;
        });
        expect(codes(seen)).toEqual(['ADN0503']);
        expect(seen[0].message).toMatch(/NOT being enforced/);
    });

    it('ADN0507: a @Telemetry opt-in vetoed by @Sensitive', () => {
        setObservationSink({record: () => undefined});
        const seen = capture(() => {
            class C {
                @Observe()
                login(@Sensitive() @Telemetry.value() password: string): void {
                    void password;
                }
            }
            new C().login('x');
        });
        setObservationSink(null);
        expect(codes(seen)).toEqual(['ADN0507']);
    });

    it('ADN0508: a parameter decorator on a rest parameter types only its first argument', () => {
        const seen = capture(() => {
            @Contract()
            class Sum {
                add(@GreaterThanEqual(0) first: number, @GreaterThanEqual(0) ...rest: number[]) {
                    return first + rest.length;
                }
            }
            void Sum;
        });
        expect(codes(seen)).toEqual(['ADN0508']);
        expect(seen[0].message).toMatch(/rest parameter '\.\.\.rest' carries a parameter decorator/);
    });

    it('a sink that reads only the message keeps working', () => {
        const messages: string[] = [];
        setContractDiagnosticsSink(m => messages.push(m));
        try {
            contract({params: [S.Str(), N.Finite()]}, (a: string, b = 1) => [a, b]);
        } finally {
            setContractDiagnosticsSink(null);
        }
        expect(messages).toHaveLength(1);
        expect(messages[0]).toMatch(/^\[adorn\] /);
    });
});
