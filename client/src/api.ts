import axios from "axios";
export const api=axios.create({baseURL:"/api/v1",withCredentials:true});
api.interceptors.response.use(r=>r,e=>Promise.reject(e.response?.data?.message||"Something went wrong. Check the API and database."));
