import "dotenv/config";

const apiKey = process.env.API_KEY;
const baseUrl = process.env.BASE_URL;
const model = process.env.MODEL;

if(!apiKey){
    throw new Error("Invalid API Key");
}


export {apiKey, baseUrl, model};

