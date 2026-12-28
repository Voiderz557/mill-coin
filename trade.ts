import {
  PublicKey, Connection, Transaction, TransactionInstruction,
  SystemProgram, ComputeBudgetProgram, clusterApiUrl
} from "@solana/web3.js";

// Devnet only. Set ACTION to BUY, SELL, COLLECT or STATUS.
// Leave EXECUTE false for a simulation. No mainnet transactions.
const ACTION: string = "BUY";
const EXECUTE = false;
const BUY_LAMPORTS = 1000000; // 0.001 test SOL
const SELL_TOKENS = 1000;     // 1,000 test MILL
const SLIPPAGE_BPS = 200;    // maximum 2% below the current quote
const POOL_ADDRESS = "";     // Leave empty to discover your canonical MILL/WSOL pool.

const connection = new Connection(clusterApiUrl("devnet"), "confirmed");
const wallet = pg.wallet.publicKey;
const MILL = new PublicKey("88JZk55sknmkVeuQj8MG2muvpHwYEAQDdcRfRVQp4Q5R");
const WSOL = new PublicKey("So11111111111111111111111111111111111111112");
const CPMM = new PublicKey("DRaycpLY18LhpbydsBWbVJtxpNv9oXPgjRSfpF2bWpYb");
const TOKEN = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const ATA = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");

const pda = (seeds: Buffer[]) => PublicKey.findProgramAddressSync(seeds, CPMM)[0];
const ata = (mint: PublicKey) => PublicKey.findProgramAddressSync(
  [wallet.toBuffer(), TOKEN.toBuffer(), mint.toBuffer()], ATA
)[0];
const ro = (pubkey: PublicKey) => ({pubkey, isSigner: false, isWritable: false});
const rw = (pubkey: PublicKey) => ({pubkey, isSigner: false, isWritable: true});
const signer = (pubkey: PublicKey) => ({pubkey, isSigner: true, isWritable: true});
const u16be = (n: number) => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; };
const B = BigInt;
const ZERO = B(0), ONE = B(1), TWO32 = B(4294967296), DENOM = B(1000000);
function read64(b: Buffer, o: number): bigint {
  return B(b.readUInt32LE(o)) + TWO32 * B(b.readUInt32LE(o+4));
}
function u64(n: bigint): Buffer {
  if (n < ZERO || n >= TWO32*TWO32) throw new Error("Amount outside u64");
  const b = Buffer.alloc(8);
  b.writeUInt32LE(Number(n % TWO32),0);
  b.writeUInt32LE(Number(n / TWO32),4);
  return b;
}
function pk(b: Buffer, o: number) { return new PublicKey(b.subarray(o,o+32)); }
function display(n: bigint, decimals: number) {
  const s = n.toString().padStart(decimals + 1, "0");
  if (!decimals) return s;
  return s.slice(0, -decimals) + "." + s.slice(-decimals);
}
const ceilDiv = (n: bigint, d: bigint) => (n+d-ONE)/d;
const [m0,m1] = [MILL,WSOL].sort((a,b)=>Buffer.compare(a.toBuffer(),b.toBuffer()));
const configKeys = Array.from({length:21},(_,i)=>pda([Buffer.from("amm_config"),u16be(i)]));
const poolKeys = POOL_ADDRESS
  ? [new PublicKey(POOL_ADDRESS)]
  : configKeys.map(c=>pda([Buffer.from("pool"), c.toBuffer(),m0.toBuffer(),m1.toBuffer()]));
const poolAccounts = await connection.getMultipleAccountsInfo(poolKeys);
const found = poolAccounts.flatMap((a,i)=>{
  if (!a || !a.owner.equals(CPMM) || a.data.length < 413) return [];
  const d = a.data;
  if (!pk(d,40).equals(wallet) || !pk(d,168).equals(m0) || !pk(d,200).equals(m1)) return [];
  if (!pk(d,232).equals(TOKEN) || !pk(d,264).equals(TOKEN)) return [];
  return [{address:poolKeys[i],data:d}];
});
if (found.length !== 1) throw new Error("Found "+found.length+" MILL pools for this wallet. Enter your exact POOL_ADDRESS.");
const pool = found[0].address;
const state = found[0].data;
if (state[390] !== 1 || state[389] !== 0)
  throw new Error("Pool does not have the expected both-input creator-fee setting.");
const cfg = pk(state,8);
const vault0 = pk(state,72), vault1 = pk(state,104), observation = pk(state,296);
const authority = pda([Buffer.from("vault_and_lp_mint_auth_seed")]);
const creatorShare = pda([Buffer.from("creator_fee_share"),wallet.toBuffer(),cfg.toBuffer()]);
const d0 = state[331], d1 = state[332];

const [config, v0, v1] = await connection.getMultipleAccountsInfo([cfg,vault0,vault1]);
if (!config || !config.owner.equals(CPMM) || config.data.length < 124 || !v0 || !v1 ||
    !v0.owner.equals(TOKEN) || !v1.owner.equals(TOKEN) || v0.data.length < 72 || v1.data.length < 72 ||
    !pk(v0.data,0).equals(m0) || !pk(v1.data,0).equals(m1)) throw new Error("Pool accounts invalid");
const tradeRate = read64(config.data,12), creatorRate = read64(config.data,108);
if (tradeRate + creatorRate >= DENOM) throw new Error("Invalid fee rates");
const creator0 = read64(state,397), creator1 = read64(state,405);
const reserve0 = read64(v0.data,64) - read64(state,341) - read64(state,357) - creator0;
const reserve1 = read64(v1.data,64) - read64(state,349) - read64(state,365) - creator1;
if (reserve0 <= ZERO || reserve1 <= ZERO) throw new Error("Pool has no available liquidity");
const label = (m: PublicKey) => m.equals(MILL) ? "MILL" : "wSOL";

console.log("Devnet pool:", pool.toBase58());
console.log("Trade fee:", Number(tradeRate)/10000, "%");
console.log("Gross creator fee:", Number(creatorRate)/10000, "% before protocol share");
console.log("Reserves:", display(reserve0,d0), label(m0), "/", display(reserve1,d1), label(m1));
console.log("Accrued gross creator fees:", display(creator0,d0), label(m0), "/",display(creator1,d1),label(m1));

function addAta(tx: Transaction,m: PublicKey) {
  tx.add(new TransactionInstruction({programId:ATA,
    keys:[signer(wallet),rw(ata(m)),ro(wallet),ro(m),ro(SystemProgram.programId),ro(TOKEN)],
    data:Buffer.from([1])}));
}
async function finish(tx: Transaction) {
  const latest=await connection.getLatestBlockhash();
  tx.feePayer=wallet;
  tx.recentBlockhash=latest.blockhash;
  const preview=await connection.simulateTransaction(tx);
  if(preview.value.err) {
    console.log("Simulation logs:",preview.value.logs);
    throw new Error("Simulation failed; no transaction submitted: "+JSON.stringify(preview.value.err));
  }
  console.log("PREVIEW SUCCESS — no transaction submitted");
  if(!EXECUTE) {
    console.log("Review the action and amount. Change EXECUTE to true to submit this Devnet transaction.");
    return;
  }
  const fresh=await connection.getLatestBlockhash();
  tx.recentBlockhash=fresh.blockhash;
  const signed=await pg.wallet.signTransaction(tx);
  const signature=await connection.sendRawTransaction(signed.serialize());
  const result=await connection.confirmTransaction({signature,...fresh},"confirmed");
  if(result.value.err) throw new Error(JSON.stringify(result.value.err));
  console.log("ACTION SUCCESS:",ACTION);
  console.log("Signature:",signature);
  console.log("Refresh with ACTION = STATUS to view new reserves and accrued fees.");
}
async function swap(buy:boolean) {
  if ((state[329] & 4) !== 0) throw new Error("Swaps are disabled");
  if (!Number.isSafeInteger(BUY_LAMPORTS) || !Number.isSafeInteger(SELL_TOKENS) ||
      BUY_LAMPORTS<=0 || SELL_TOKENS<=0 || !Number.isInteger(SLIPPAGE_BPS) ||
      SLIPPAGE_BPS<0 || SLIPPAGE_BPS>500) throw new Error("Invalid trade or slippage setting");
  const inMint=buy?WSOL:MILL, outMint=buy?MILL:WSOL;
  const front=inMint.equals(m0);
  const inDecimals=front?d0:d1, outDecimals=front?d1:d0;
  const amountIn=buy?B(BUY_LAMPORTS):B(SELL_TOKENS)*B("1" + "0".repeat(inDecimals));
  const rin=front?reserve0:reserve1, rout=front?reserve1:reserve0;
  const net=amountIn-ceilDiv(amountIn*(tradeRate+creatorRate),DENOM);
  if(net<=ZERO) throw new Error("Trade too small");
  const quoted=rout*net/(rin+net);
  const minOut=quoted*B(10000-SLIPPAGE_BPS)/B(10000);
  if(minOut<=ZERO) throw new Error("Quoted output too small");
  console.log("Spend:",display(amountIn,inDecimals),label(inMint));
  console.log("Estimated receive:",display(quoted,outDecimals),label(outMint));
  console.log("Minimum receive:",display(minOut,outDecimals),label(outMint));

  const tx=new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({units:400000}));
  const [aIn,aOut]=await connection.getMultipleAccountsInfo([ata(inMint),ata(outMint)]);
  if(aIn && (!aIn.owner.equals(TOKEN)||!pk(aIn.data,0).equals(inMint))) throw new Error("Invalid input ATA");
  if(aOut && (!aOut.owner.equals(TOKEN)||!pk(aOut.data,0).equals(outMint))) throw new Error("Invalid output ATA");
  if(!aIn) {
    if(!buy) throw new Error("No MILL source account");
    addAta(tx,inMint);
  }
  if(!aOut) addAta(tx,outMint);
  const balance=aIn?read64(aIn.data,64):ZERO;
  if(balance<amountIn) {
    if(!buy) throw new Error("Not enough MILL");
    const wrap=amountIn-balance;
    if(wrap>B(Number.MAX_SAFE_INTEGER)) throw new Error("Wrap amount too large");
    tx.add(SystemProgram.transfer({fromPubkey:wallet,toPubkey:ata(WSOL),lamports:Number(wrap)}));
    tx.add(new TransactionInstruction({programId:TOKEN,keys:[rw(ata(WSOL))],data:Buffer.from([17])}));
  }
  tx.add(new TransactionInstruction({
    programId:CPMM,
    keys:[signer(wallet),ro(authority),ro(cfg),rw(pool),rw(ata(inMint)),rw(ata(outMint)),
      rw(front?vault0:vault1),rw(front?vault1:vault0),ro(TOKEN),ro(TOKEN),
      ro(inMint),ro(outMint),rw(observation)],
    data:Buffer.concat([Buffer.from([143,190,90,218,196,30,51,222]),u64(amountIn),u64(minOut)])
  }));
  await finish(tx);
}
async function collect() {
  if(creator0===ZERO && creator1===ZERO) {
    console.log("No creator fees have accrued yet.");
    return;
  }
  const tx=new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({units:400000}));
  const dests=await connection.getMultipleAccountsInfo([ata(m0),ata(m1)]);
  if(!dests[0]) addAta(tx,m0);
  if(!dests[1]) addAta(tx,m1);
  tx.add(new TransactionInstruction({
    programId:CPMM,
    keys:[signer(wallet),ro(authority),rw(pool),ro(cfg),rw(vault0),rw(vault1),
      ro(m0),ro(m1),rw(ata(m0)),rw(ata(m1)),ro(TOKEN),ro(TOKEN),
      ro(ATA),ro(SystemProgram.programId),ro(creatorShare)],
    data:Buffer.from([20,22,86,123,198,28,219,132])
  }));
  await finish(tx);
}

if(ACTION==="BUY") await swap(true);
else if(ACTION==="SELL") await swap(false);
else if(ACTION==="COLLECT") await collect();
else if(ACTION==="STATUS") console.log("Status only. No transaction.");
else throw new Error("ACTION must be BUY, SELL, COLLECT or STATUS");
