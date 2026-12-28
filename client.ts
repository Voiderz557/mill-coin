import {
  PublicKey, Connection, Transaction, TransactionInstruction,
  SystemProgram, clusterApiUrl
} from "@solana/web3.js";

// Devnet only. No real funds, private keys or recovery phrases required.
const connection = new Connection(clusterApiUrl("devnet"), "confirmed");
const mint = new PublicKey("88JZk55sknmkVeuQj8MG2muvpHwYEAQDdcRfRVQp4Q5R");
const program = new PublicKey("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");
const tokenProgram = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const wallet = pg.wallet.publicKey;
const uri = "https://raw.githubusercontent.com/Voiderz557/mill-coin/main/metadata.json";

const info = await connection.getAccountInfo(mint);
if (!info || !info.owner.equals(tokenProgram) || info.data.length < 82) {
  throw new Error("Standard SPL token mint not found on Devnet.");
}

const [metadata] = PublicKey.findProgramAddressSync(
  [Buffer.from("metadata"), program.toBuffer(), mint.toBuffer()], program
);

function str(value: string) {
  const bytes = Buffer.from(value, "utf8");
  const length = Buffer.alloc(4);
  length.writeUInt32LE(bytes.length);
  return Buffer.concat([length, bytes]);
}

const dataV2 = Buffer.concat([
  str("Mill Coin"), str("MILL"), str(uri),
  Buffer.from([0, 0, 0, 0, 0])
]);

const existing = await connection.getAccountInfo(metadata);
let ix: TransactionInstruction;

if (existing) {
  if (!existing.owner.equals(program)) {
    throw new Error("Unexpected metadata account owner.");
  }
  console.log("Updating existing metadata...");
  ix = new TransactionInstruction({
    programId: program,
    keys: [
      { pubkey: metadata, isSigner: false, isWritable: true },
      { pubkey: wallet, isSigner: true, isWritable: false }
    ],
    // UpdateMetadataAccountV2: DataV2 Some, unchanged authority,
    // unchanged primary sale flag and mutability.
    data: Buffer.concat([Buffer.from([15, 1]), dataV2, Buffer.from([0, 0, 0])])
  });
} else {
  console.log("Creating metadata...");
  ix = new TransactionInstruction({
    programId: program,
    keys: [
      { pubkey: metadata, isSigner: false, isWritable: true },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: wallet, isSigner: true, isWritable: false },
      { pubkey: wallet, isSigner: true, isWritable: true },
      { pubkey: wallet, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false }
    ],
    // CreateMetadataAccountV3: mutable metadata, no collection details.
    data: Buffer.concat([Buffer.from([33]), dataV2, Buffer.from([1, 0])])
  });
}

const latest = await connection.getLatestBlockhash();
const tx = new Transaction().add(ix);
tx.recentBlockhash = latest.blockhash;
tx.feePayer = wallet;

const signed = await pg.wallet.signTransaction(tx);
const signature = await connection.sendRawTransaction(signed.serialize());
const result = await connection.confirmTransaction({signature, ...latest}, "confirmed");
if (result.value.err) throw new Error(JSON.stringify(result.value.err));

console.log("SUCCESS: Mill Coin metadata saved!");
console.log("Signature:", signature);
console.log("Metadata:", uri);
console.log("Explorer: https://explorer.solana.com/address/" + mint.toBase58() + "?cluster=devnet");
