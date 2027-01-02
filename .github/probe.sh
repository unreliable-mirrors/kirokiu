PRI='sleep 0.5; echo "  pri $(ps -o pri=,nice= -p $$)"; exit 7'
t() { echo "== $*"; "$@" /bin/sh -c "$PRI"; echo "  exit $?"; }
U="taskpolicy -c utility"
t env; t nice -n 10; t $U; t $U nice -n 10; t $U $U nice
t taskpolicy -c background; t taskpolicy -c background $U; t taskpolicy -c maintenance $U; t taskpolicy -b; t taskpolicy -b $U
t $U taskpolicy -c user-interactive; t $U taskpolicy -c default; t $U taskpolicy -B; t $U taskpolicy -a; t taskpolicy -b taskpolicy -B
echo "== exit codes"; printf '#!/no/such\n' > bad; chmod +x bad; printf 'echo by sh\n' > none; chmod +x none
for p in ./missing ./bad ./none /tmp; do nice -n 10 -- $p; echo "nice $p $?"; $U nice -n 10 -- $p; echo "both $p $?"; done
echo "== changed while it runs"
sh -c 'sleep 6' & p=$!
s() { sleep 0.4; echo "  $1: $(ps -o pri=,nice= -p $p)"; }
s before; taskpolicy -b -p $p; s "-b"; taskpolicy -B -p $p; s "-B"; taskpolicy -c utility -p $p; s "-c"; renice 10 $p; s renice; renice 0 $p; s "renice 0"
$U sh -c 'sleep 4' & p=$!
s clamped; taskpolicy -b -p $p; s "-b"; taskpolicy -B -p $p; s "-B"
echo "== own task priority by proc_pidinfo"
cat > pti.ts <<'T'
import { dlopen, ptr } from "bun:ffi";
const { symbols: m } = dlopen("libSystem.B.dylib", { proc_pidinfo: { args: ["i32","i32","u64","ptr","i32"], returns: "i32" }, qos_class_self: { args: [], returns: "u32" }, qos_class_main: { args: [], returns: "u32" } });
const b = new DataView(new ArrayBuffer(96)); const n = m.proc_pidinfo(process.pid, 4, 0, ptr(b), 96);
console.log(process.argv[2], n, "pti", b.getInt32(92, true), "policy", b.getInt32(48, true), "qos", m.qos_class_self(), m.qos_class_main());
const late: number[] = []; for (let i = 0; i < 300; i++) { const t = performance.now(); await Bun.sleep(5); late.push(performance.now() - t - 5); }
late.sort((a, c) => a - c); console.log("  sleep 5 late by", late[150]!.toFixed(2), late[285]!.toFixed(2));
T
bun pti.ts plain; nice -n 10 bun pti.ts nice; $U bun pti.ts utility; taskpolicy -c background bun pti.ts cbackground; taskpolicy -b bun pti.ts b; bun pti.ts plain; $U bun pti.ts utility
