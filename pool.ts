import {
  PublicKey, Connection, Transaction, TransactionInstruction,
  SystemProgram, ComputeBudgetProgram, clusterApiUrl
} from "@solana/web3.js";

// DEVNET ONLY. Preview first, then change this to true once the preview succeeds.
const EXECUTE = false;
const MILL_SEED = 1000000;
const SOL_SEED = 0.1;

const connection = new Connection(clusterApiUrl("devnet"), "confirmed");
const wallet = pg.wallet.publicKey;
const MILL = new PublicKey("88JZk55sknmkVeuQj8MG2muvpHwYEAQDdcRfRVQp4Q5R");
const WSOL = new PublicKey("So11111111111111111111111111111111111111112");
const CPMM = new PublicKey("DRaycpLY18LhpbydsBWbVJtxpNv9oXPgjRSfpF2bWpYb");
const FEE_RECEIVER = new PublicKey("3oE58BKVt8KuYkGxx8zBojugnymWmBiyafWgMrnb6eYy");
const TOKEN = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const ATA = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");

const pda = (seeds: Buffer[]) => PublicKey.findProgramAddressSync(seeds, CPMM)[0];
const ata = (mint: PublicKey) => PublicKey.findProgramAddressSync(
  [wallet.toBuffer(), TOKEN.toBuffer(), mint.toBuffer()], ATA
)[0];
const u16be = (n: number) => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; };
const u64 = (n: number) => {
  if (!Number.isSafeInteger(n) || n < 0) throw new Error("Invalid raw amount");
  const b = Buffer.alloc(8);
  b.writeUInt32LE(n % 4294967296, 0);
  b.writeUInt32LE(Math.floor(n / 4294967296), 4);
  return b;
};
const read64 = (b: Buffer, offset: number) => {
  const n = b.readUInt32LE(offset) + 4294967296 * b.readUInt32LE(offset + 4);
  if (!Number.isSafeInteger(n)) throw new Error("Unexpected oversized value");
  return n;
};
const ro = (pubkey: PublicKey) => ({pubkey, isSigner: false, isWritable: false});
const rw = (pubkey: PublicKey) => ({pubkey, isSigner: false, isWritable: true});
const signer = (pubkey: PublicKey) => ({pubkey, isSigner: true, isWritable: true});

const [mintInfo, programInfo, feeReceiverInfo] = await connection.getMultipleAccountsInfo([MILL, CPMM, FEE_RECEIVER]);
if (!mintInfo || !mintInfo.owner.equals(TOKEN) || mintInfo.data.length < 82) throw new Error("MILL mint not found on Devnet");
if (!programInfo?.executable || !feeReceiverInfo?.owner.equals(TOKEN)) throw new Error("Raydium Devnet setup unavailable");

const mintDecimals = mintInfo.data[44];
const millRaw = MILL_SEED * 10 ** mintDecimals;
const solRaw = Math.round(SOL_SEED * 1e9);
if (!Number.isSafeInteger(millRaw)) throw new Error("Initial MILL amount too large");

// Read actual on-chain fee tiers, rather than assuming mainnet rates.
const configKeys = Array.from({length: 21}, (_, i) => pda([Buffer.from("amm_config"), u16be(i)]));
const configs = await connection.getMultipleAccountsInfo(configKeys);
const choices = configs.flatMap((c, index) => {
  if (!c || !c.owner.equals(CPMM) || c.data.length < 124 || c.data[9] !== 0) return [];
  return [{index, address: configKeys[index], tradeRate: read64(c.data, 12),
    creatorRate: read64(c.data, 108), creationFee: read64(c.data, 36)}];
}).filter(c => c.creatorRate > 0 && c.creatorRate < 100000 && c.tradeRate < 100000);
if (!choices.length) throw new Error("No enabled Devnet fee tier with a nonzero creator fee was found. No pool created.");
// Prefer a 0.25% swap fee, then the creator fee nearest 0.3%.
choices.sort((a,b) => Math.abs(a.tradeRate-2500)-Math.abs(b.tradeRate-2500) ||
  Math.abs(a.creatorRate-3000)-Math.abs(b.creatorRate-3000) || a.index-b.index);
const cfg = choices[0];
console.log("Devnet fee tier:", cfg.index);
console.log("Trading fee:", cfg.tradeRate / 10000, "%");
console.log("Gross creator fee:", cfg.creatorRate / 10000, "% (before any protocol share)");
console.log("Pool creation fee:", cfg.creationFee / 1e9, "test SOL");
console.log("Initial liquidity:", MILL_SEED, "MILL +", SOL_SEED, "test SOL");

const mints = [MILL, WSOL].sort((a,b) => Buffer.compare(a.toBuffer(), b.toBuffer()));
const [m0,m1] = mints;
const pool = pda([Buffer.from("pool"), cfg.address.toBuffer(), m0.toBuffer(), m1.toBuffer()]);
const lp = pda([Buffer.from("pool_lp_mint"), pool.toBuffer()]);
const authority = pda([Buffer.from("vault_and_lp_mint_auth_seed")]);
const vault = (m: PublicKey) => pda([Buffer.from("pool_vault"), pool.toBuffer(), m.toBuffer()]);
const observation = pda([Buffer.from("observation"), pool.toBuffer()]);
if (await connection.getAccountInfo(pool)) throw new Error("Pool already exists: " + pool.toBase58());

const millAta = ata(MILL);
const solAta = ata(WSOL);
const [millAccount, solAccount, walletLamports] = await Promise.all([
  connection.getAccountInfo(millAta), connection.getAccountInfo(solAta), connection.getBalance(wallet)
]);
if (!millAccount || !millAccount.owner.equals(TOKEN) || millAccount.data.length < 72 || Buffer.compare(Buffer.from(millAccount.data.subarray(64,72)).reverse(), u64(millRaw).reverse()) < 0)
  throw new Error("Not enough MILL in the connected wallet's associated account.");
if (solAccount && !solAccount.owner.equals(TOKEN)) throw new Error("Unexpected wrapped SOL account");
const oldWrapped = solAccount ? read64(solAccount.data,64) : 0;
const neededWrap = Math.max(0, solRaw-oldWrapped);
console.log("Wallet test SOL:", walletLamports / 1e9);
if (walletLamports < neededWrap + cfg.creationFee + 10000000)
  throw new Error("Not enough Devnet SOL for liquidity plus pool creation and account fees. Request more free Devnet SOL.");

const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({units: 500000}));
if (!solAccount) {
  tx.add(new TransactionInstruction({
    programId: ATA,
    keys: [signer(wallet), rw(solAta), ro(wallet), ro(WSOL), ro(SystemProgram.programId), ro(TOKEN)],
    data: Buffer.from([1]) // idempotent associated token account creation
  }));
}
if (neededWrap) {
  tx.add(SystemProgram.transfer({fromPubkey:wallet, toPubkey:solAta, lamports:neededWrap}));
  tx.add(new TransactionInstruction({programId:TOKEN, keys:[rw(solAta)], data:Buffer.from([17])}));
}
const amount0 = m0.equals(MILL) ? millRaw : solRaw;
const amount1 = m1.equals(MILL) ? millRaw : solRaw;

// Raydium InitializeV2, Some(BothToken) creator-fee setting (fee on swap input).
tx.add(new TransactionInstruction({
  programId: CPMM,
  keys: [signer(wallet), ro(cfg.address), ro(authority), rw(pool), ro(m0), ro(m1),
    rw(lp), rw(ata(m0)), rw(ata(m1)), rw(ata(lp)), rw(vault(m0)), rw(vault(m1)),
    rw(FEE_RECEIVER), rw(observation), ro(TOKEN), ro(TOKEN), ro(TOKEN),
    ro(ATA), ro(SystemProgram.programId)],
  data: Buffer.concat([Buffer.from([67,153,175,39,218,16,38,32]),
    u64(amount0), u64(amount1), u64(0), Buffer.from([1,0])])
}));

const latest = await connection.getLatestBlockhash();
tx.feePayer = wallet;
tx.recentBlockhash = latest.blockhash;
// Preview transaction without passing any real funds or broadcasting.
const preview = await connection.simulateTransaction(tx);
if (preview.value.err) {
  console.log("Simulation logs:", preview.value.logs);
  throw new Error("Simulation failed; nothing was submitted: " + JSON.stringify(preview.value.err));
}
console.log("PREVIEW SUCCESS. No transaction submitted yet.");
console.log("Pool address:", pool.toBase58());
console.log("LP token mint:", lp.toBase58());
if (EXECUTE) {
  const signingBlockhash = await connection.getLatestBlockhash();
  tx.recentBlockhash = signingBlockhash.blockhash;
  const signed = await pg.wallet.signTransaction(tx);
  const signature = await connection.sendRawTransaction(signed.serialize());
  const result = await connection.confirmTransaction({signature,...signingBlockhash}, "confirmed");
  if (result.value.err) throw new Error(JSON.stringify(result.value.err));
  console.log("POOL CREATED:", pool.toBase58());
  console.log("Explorer: https://explorer.solana.com/address/" + pool.toBase58() + "?cluster=devnet");
  console.log("Signature:", signature);
} else {
  console.log("Review the fee tier and seed amounts; change EXECUTE to true only when ready.");
}
