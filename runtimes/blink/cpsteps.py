# CoolProp step by step: each line is one value; run natively and under Blink and diff, so the
# first differing line says where the NaN starts. Every step is guarded, so one failure does
# not hide the rest.
import CoolProp
import CoolProp.CoolProp as CP


def step(name, fn):
    try:
        v = fn()
    except Exception as e:  # noqa: BLE001
        v = "ERR " + str(e).splitlines()[0][:160]
    print(f"{name} = {v!r}", flush=True)


step("version", lambda: CoolProp.__version__)
step("pow", lambda: CP.PropsSI("Tcrit", "Water"))
for fluid in ["Water", "Nitrogen"]:
    AS = None
    try:
        AS = CP.AbstractState("HEOS", fluid)
    except Exception as e:  # noqa: BLE001
        print(f"{fluid} AbstractState ERR {e}")
        continue
    step(f"{fluid} Tc", AS.T_critical)
    step(f"{fluid} pc", AS.p_critical)
    step(f"{fluid} rhoc", AS.rhomolar_critical)
    step(f"{fluid} Ttriple", AS.Ttriple)
    step(f"{fluid} M", AS.molar_mass)
    T = 300.0 if fluid == "Water" else 100.0
    step(f"{fluid} psat_anc({T})", lambda: AS.saturation_ancillary(CP.iP, 0, CP.iT, T))
    step(f"{fluid} rhoL_anc({T})", lambda: AS.saturation_ancillary(CP.iDmolar, 0, CP.iT, T))
    step(f"{fluid} rhoV_anc({T})", lambda: AS.saturation_ancillary(CP.iDmolar, 1, CP.iT, T))

    def dt():
        AS.update(CP.DmolarT_INPUTS, 55000.0 if fluid == "Water" else 28000.0, T)
        return (AS.p(), AS.hmolar(), AS.alphar(), AS.dalphar_dDelta())

    step(f"{fluid} DT update", dt)

    def qt():
        AS.update(CP.QT_INPUTS, 0, T)
        return (AS.p(), AS.rhomolar())

    step(f"{fluid} QT update", qt)

    def pt():
        AS.update(CP.PT_INPUTS, 101325.0, T)
        return AS.rhomass()

    step(f"{fluid} PT update", pt)
step("IF97 rho", lambda: CP.PropsSI("D", "T", 300, "P", 101325, "IF97::Water"))
step("PropsSI rho", lambda: CP.PropsSI("D", "T", 300, "P", 101325, "Water"))
